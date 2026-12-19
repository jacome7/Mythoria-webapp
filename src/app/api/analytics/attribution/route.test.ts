import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { analyticsReference } from '@/lib/analytics/reference';

const mockSelect = jest.fn();
const mockUpdate = jest.fn();
const mockInsert = jest.fn();
const mockAttributionError = jest.fn();

jest.mock('@/db', () => ({
  db: {
    select: mockSelect,
    update: mockUpdate,
    insert: mockInsert,
  },
}));

jest.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: null }) }));
jest.mock('winston', () => ({
  createLogger: () => ({ error: (...args: unknown[]) => mockAttributionError(...args) }),
  format: { combine: jest.fn(), timestamp: jest.fn(), json: jest.fn() },
  transports: { Console: jest.fn() },
}));

import { POST } from './route';

const choice = Date.now() - 1000;
const attributionId = '00000000-0000-4000-8000-000000000001';
const analyticsContext = {
  clientId: '123.456',
  sessionId: 1712345678,
  pageLocation: 'https://mythoria.pt/en-US/pricing?gclid=secret',
  pageReferrer: 'https://mythoria.pt/en-US',
  consent: {
    analyticsStorage: 'granted',
    adUserData: 'denied',
    adPersonalization: 'denied',
  },
};

function request(
  body: Record<string, unknown> | string,
  withCookie = false,
  advertising = false,
): NextRequest {
  const consent = encodeURIComponent(
    JSON.stringify({
      version: 3,
      timestamp: choice,
      state: { analytics_storage: 'granted', ad_user_data: advertising ? 'granted' : 'denied' },
      preferences: { advertising },
    }),
  );
  return new NextRequest('https://mythoria.pt/api/analytics/attribution', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: `mythoria_consent=${consent}${withCookie ? `; mythoria_attribution=${attributionId}` : ''}`,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function selectRows(rows: unknown[]) {
  rows = rows.map((row) => ({
    consentVersion: 3,
    consentChoiceAt: new Date(choice),
    ...(row as object),
  }));
  const result = {
    limit: jest.fn().mockResolvedValue(rows),
    then: (resolve: (value: unknown[]) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject),
  };
  return {
    from: jest.fn(() => ({ where: jest.fn(() => result) })),
  };
}

describe('POST /api/analytics/attribution', () => {
  beforeEach(() => {
    mockSelect.mockReset();
    mockUpdate.mockReset();
    mockInsert.mockReset();
    mockAttributionError.mockClear();
  });

  it('treats malformed JSON as a client error without logging the input', async () => {
    const response = await POST(request('{"private":"malformed'));
    expect(response.status).toBe(400);
    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockAttributionError).not.toHaveBeenCalled();
  });

  it('logs the failed database stage and safe SQLSTATE with a correlation ID', async () => {
    const cause = Object.assign(new Error('private database detail'), { code: '42P01' });
    mockSelect.mockImplementation(() => {
      throw new Error('private SQL and parameters', { cause });
    });
    const response = await POST(request({ analyticsContext }, true));
    const requestId = response.headers.get('x-request-id');
    expect(response.status).toBe(500);
    expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
    expect(await response.json()).toEqual({ error: 'Attribution capture failed' });
    expect(mockAttributionError).toHaveBeenCalledWith('Failed to capture analytics attribution', {
      severity: 'ERROR',
      requestId,
      stage: 'receipt_lookup',
      elapsedMs: expect.any(Number),
      retry: false,
      errorType: 'Error',
      sqlState: '42P01',
      lookupMs: expect.any(Number),
      lookupRetried: false,
      transient: false,
    });
  });

  it('bounds transient receipt retries and fails open without writing', async () => {
    mockSelect.mockImplementation(() => {
      throw new Error('query', {
        cause: Object.assign(new Error('private'), { code: 'ECONNRESET' }),
      });
    });
    const response = await POST(request({ analyticsContext }, true));
    expect(response.status).toBe(202);
    expect(mockSelect).toHaveBeenCalledTimes(2);
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it('leaves consented receipt collection paused without reading or writing attribution', async () => {
    const env = jest.replaceProperty(process, 'env', {
      ...process.env,
      ANALYTICS_PRIVACY_PAUSE: 'true',
    });
    try {
      const response = await POST(request({ analyticsContext }, true));
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ captured: false });
      expect(response.cookies.get('mythoria_attribution')).toBeUndefined();
      expect(mockSelect).not.toHaveBeenCalled();
      expect(mockUpdate).not.toHaveBeenCalled();
      expect(mockInsert).not.toHaveBeenCalled();
    } finally {
      env.restore();
    }
  });

  it('captures immutable first-touch and mutable latest-touch fields on first visit', async () => {
    mockInsert.mockReturnValue({
      values: jest.fn((values) => ({
        returning: jest.fn().mockResolvedValue([{ attributionId }]),
        values,
      })),
    });

    const response = await POST(
      request({
        analyticsContext,
        primaryIntent: 'romance',
        campaign: {
          utm_source: 'google',
          utm_medium: 'cpc',
          utm_campaign: 'summer',
          gclid: 'click-1',
        },
      }),
    );

    expect(response.status).toBe(200);
    const insertValues = mockInsert.mock.results[0]?.value.values.mock.calls[0]?.[0];
    expect(insertValues).toMatchObject({
      firstLandingPath: '/en-US/pricing',
      firstPrimaryIntent: 'romance',
      firstUtmSource: 'google',
      latestPath: '/en-US/pricing',
      latestReferrerPath: '/en-US',
    });
  });

  it('stores the OpenAI click/browser references only with advertising consent', async () => {
    mockInsert.mockReturnValue({
      values: jest.fn((values) => ({
        returning: jest.fn().mockResolvedValue([{ attributionId }]),
        values,
      })),
    });
    const consent = encodeURIComponent(
      JSON.stringify({
        version: 3,
        timestamp: choice,
        state: { analytics_storage: 'granted', ad_user_data: 'granted' },
        preferences: { advertising: true },
      }),
    );

    const response = await POST(
      new NextRequest('https://mythoria.pt/api/analytics/attribution', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `mythoria_consent=${consent}; __obref=ob-1`,
        },
        body: JSON.stringify({
          analyticsContext,
          oppref: '  opp-1  ',
          campaign: { utm_source: 'chatgpt', utm_medium: 'cpc', oppref: 'campaign-opp' },
        }),
      }),
    );

    expect(response.status).toBe(200);
    const insertValues = mockInsert.mock.results[0]?.value.values.mock.calls[0]?.[0];
    expect(insertValues).toMatchObject({ oppref: 'opp-1', obref: 'ob-1', utmSource: 'chatgpt' });
    expect(insertValues.opprefCapturedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(insertValues)).not.toContain('campaign-opp');
  });

  it('accepts a campaign oppref but never persists it without advertising consent', async () => {
    mockInsert.mockReturnValue({
      values: jest.fn((values) => ({
        returning: jest.fn().mockResolvedValue([{ attributionId }]),
        values,
      })),
    });

    const response = await POST(
      request({ analyticsContext, oppref: 'opp-1', campaign: { oppref: 'opp-2' } }),
    );

    expect(response.status).toBe(200);
    const insertValues = mockInsert.mock.results[0]?.value.values.mock.calls[0]?.[0];
    expect(insertValues).not.toHaveProperty('oppref');
    expect(insertValues).not.toHaveProperty('obref');
    expect(JSON.stringify(insertValues)).not.toContain('opp-');
  });

  it('clears stored OpenAI references on update once advertising is not granted', async () => {
    mockSelect.mockReturnValue(selectRows([{ attributionId, clientId: '123.456' }]));
    const set = jest.fn((_values: Record<string, unknown>) => ({
      where: () => ({ returning: async () => [{ attributionId }] }),
    }));
    mockUpdate.mockReturnValue({ set });

    await POST(request({ analyticsContext, oppref: 'opp-1' }, true));

    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ oppref: null, opprefCapturedAt: null, obref: null }),
    );
  });

  it('rejects an oversized oppref', async () => {
    const response = await POST(request({ analyticsContext, oppref: 'x'.repeat(513) }));
    expect(response.status).toBe(400);
  });

  it('preserves an existing first touch while updating the mutable latest campaign context', async () => {
    const existing = {
      attributionId,
      clientId: '123.456',
      firstLandingPath: '/en-US/original',
      firstPrimaryIntent: 'family',
      firstUtmSource: 'newsletter',
      firstUtmCampaign: 'launch',
      firstClickIdentifier: 'original-click',
      firstClickIdentifierKind: 'gclid',
      landingSlug: '/en-US/original',
      primaryIntent: 'family',
    };
    mockSelect.mockReturnValue(selectRows([existing]));
    const set = jest.fn((_values: Record<string, unknown>) => ({
      where: jest.fn(() => ({
        returning: jest.fn().mockResolvedValue([{ attributionId }]),
      })),
    }));
    mockUpdate.mockReturnValue({ set });

    const response = await POST(
      request(
        {
          analyticsContext: {
            ...analyticsContext,
            pageLocation: 'https://mythoria.pt/en-US/tell-your-story?utm_source=google',
          },
          primaryIntent: 'romance',
          campaign: {
            utm_source: 'google',
            utm_medium: 'cpc',
            utm_campaign: 'retarget',
            gbraid: 'new-click',
          },
        },
        true,
        true,
      ),
    );

    expect(response.status).toBe(200);
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        firstLandingPath: '/en-US/original',
        firstPrimaryIntent: 'family',
        firstUtmSource: 'newsletter',
        firstUtmCampaign: 'launch',
        firstClickIdentifier: 'original-click',
        firstClickIdentifierKind: 'gclid',
        latestPath: '/en-US/tell-your-story',
        utmSource: 'google',
        utmCampaign: null,
        gbraid: 'new-click',
      }),
    );
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('never writes share campaign fields into a newly captured acquisition receipt', async () => {
    const storyId = '00000000-0000-4000-8000-000000000099';
    mockSelect.mockReturnValueOnce(selectRows([{ storyId }])).mockReturnValueOnce(selectRows([]));
    mockInsert.mockReturnValue({
      values: jest.fn((values) => ({
        returning: jest.fn().mockResolvedValue([{ attributionId }]),
        values,
      })),
    });

    const response = await POST(
      request({
        analyticsContext: {
          ...analyticsContext,
          pageLocation: 'https://mythoria.pt/en-US/p/summer-story',
        },
        landingPath: '/en-US/p/summer-story',
        campaign: {
          utm_source: 'copy_link',
          utm_medium: 'referral',
          utm_campaign: 'story_share',
          utm_id: analyticsReference(storyId),
          utm_content: 'public',
        },
      }),
    );

    expect(await response.json()).toEqual({ captured: true });
    const insertValues = mockInsert.mock.results[0]?.value.values.mock.calls[0]?.[0];
    expect(insertValues.storyShareItemId).toBeUndefined();
    expect(insertValues.utmSource).toBeUndefined();
    expect(insertValues.firstUtmCampaign).toBeUndefined();
    expect(JSON.stringify(insertValues)).not.toContain(storyId);
  });

  it('preserves a paid acquisition when the current navigation is a story share', async () => {
    mockSelect.mockReturnValue(
      selectRows([
        {
          attributionId,
          clientId: '123.456',
          utmSource: 'google',
          utmCampaign: 'launch',
          gclid: 'original-gclid',
        },
      ]),
    );
    const set = jest.fn(() => ({ where: () => ({ returning: async () => [{ attributionId }] }) }));
    mockUpdate.mockReturnValue({ set });
    const response = await POST(
      request(
        {
          analyticsContext,
          landingPath: '/en-US/s/:token',
          campaign: {
            utm_source: 'native_share',
            utm_medium: 'referral',
            utm_campaign: 'story_share',
            utm_id: 'a1b2c3d4e5f6',
            utm_content: 'private_view',
            gclid: 'injected-gclid',
          },
        },
        true,
        true,
      ),
    );

    expect(await response.json()).toEqual({ captured: true });
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        firstUtmSource: 'google',
        firstUtmCampaign: 'launch',
        firstClickIdentifier: 'original-gclid',
      }),
    );
    expect(set).not.toHaveBeenCalledWith(expect.objectContaining({ utmSource: 'native_share' }));
    expect(set).not.toHaveBeenCalledWith(expect.objectContaining({ gclid: 'injected-gclid' }));
  });

  it('does not insert an unversioned fallback while the client clock is ahead', async () => {
    const req = request({});
    req.cookies.set(
      'mythoria_consent',
      JSON.stringify({
        version: 3,
        timestamp: Date.now() + 5000,
        state: { analytics_storage: 'granted' },
      }),
    );
    const result = await POST(req);
    expect(await result.json()).toMatchObject({ captured: false, reason: 'grant_unverified' });
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('does not refresh an account receipt after sign-out', async () => {
    mockSelect.mockReturnValue(
      selectRows([
        {
          attributionId,
          authorId: 'previous-owner',
          clientId: '123.456',
          sessionId: 123,
          firstUtmSource: 'google',
        },
      ]),
    );
    const values = jest.fn(() => ({ returning: async () => [{ attributionId: 'new-receipt' }] }));
    mockInsert.mockReturnValue({ values });
    const response = await POST(request({}, true));
    expect(response.cookies.get('mythoria_attribution')?.value).toBe('new-receipt');
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: undefined,
        firstUtmSource: undefined,
        sessionId: undefined,
      }),
    );
  });

  it('keeps the receipt across GA hydration and does not re-emit a legacy share open', async () => {
    const existing = {
      attributionId,
      clientId: 'fp.00000000-0000-4000-8000-000000000001',
      storyShareItemId: 'a1b2c3d4e5f6',
      storyShareExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    };
    mockSelect.mockReturnValue(selectRows([existing]));
    const set = jest.fn(() => ({ where: () => ({ returning: async () => [{ attributionId }] }) }));
    mockUpdate.mockReturnValue({ set });

    const response = await POST(request({ analyticsContext }, true));
    expect(await response.json()).toEqual({ captured: true });
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ clientId: '123.456' }));
    expect(set).toHaveBeenCalledWith(
      expect.not.objectContaining({ storyShareExpiresAt: expect.anything() }),
    );
    expect(response.cookies.get('mythoria_attribution')?.value).toBe(attributionId);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('issues an HttpOnly first-party receipt only when the HTTP request records analytics consent', async () => {
    const missing = new NextRequest('https://mythoria.pt/api/analytics/attribution', {
      method: 'POST',
      body: JSON.stringify({ analyticsContext }),
    });
    const denied = await POST(missing);
    expect(denied.status).toBe(202);
    expect(denied.cookies.get('mythoria_attribution')).toBeUndefined();
    expect(mockInsert).not.toHaveBeenCalled();

    const values = jest.fn(() => ({ returning: async () => [{ attributionId }] }));
    mockInsert.mockReturnValue({ values });
    const accepted = await POST(request({}));
    expect(accepted.cookies.get('mythoria_attribution')).toMatchObject({
      value: attributionId,
      httpOnly: true,
    });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: expect.stringMatching(/^fp\.[a-f0-9-]+$/),
      }),
    );
  });

  it.each([
    ['OAuth refresh', {}, {}, ['session_id', 'consent']],
    [
      'campaign change',
      { campaign: { utm_source: 'newsletter', utm_medium: 'email' } },
      {},
      ['utm_source'],
    ],
    ['session change', {}, { sessionId: 1712345999 }, ['session_id']],
    [
      'ad consent change',
      {},
      { consent: { ...analyticsContext.consent, adUserData: 'granted' } },
      ['consent'],
    ],
  ])(
    'uses the actual persisted acquisition context for the timestamp boundary on %s',
    async (_name, body, context, expectedColumns) => {
      const originalTime = new Date('2026-09-05T10:59:00Z');
      const existing = {
        attributionId,
        clientId: '123.456',
        sessionId: analyticsContext.sessionId,
        createdAt: originalTime,
        latestAttributionAt: originalTime,
        utmCampaign: 'original-campaign',
        consent: analyticsContext.consent,
      };
      mockSelect.mockReturnValue(selectRows([existing]));
      const set = jest.fn((_values: Record<string, unknown>) => ({
        where: () => ({ returning: async () => [{ attributionId }] }),
      }));
      mockUpdate.mockReturnValue({ set });
      const response = await POST(
        request(
          {
            ...body,
            analyticsContext: {
              ...analyticsContext,
              ...context,
              pageLocation: 'https://mythoria.pt/en-US/sign-up',
              pageReferrer: 'https://mythoria.pt/en-US/lp/casais',
              engagementTimeMsec: 900,
            },
          },
          true,
          _name === 'ad consent change',
        ),
      );
      expect(response.status).toBe(200);
      const update = set.mock.calls[0][0] as unknown as Record<string, unknown>;
      const query = new PgDialect().sqlToQuery(
        update.latestAttributionAt as import('drizzle-orm').SQL,
      );
      expect(query.sql).toContain('case when');
      expect(query.sql).toContain(
        'then coalesce("analytics_attributions"."latest_attribution_at", "analytics_attributions"."created_at")',
      );
      expect(query.sql).toContain('::timestamptz end');
      for (const field of expectedColumns)
        expect(query.sql).toContain(`"${field}" is not distinct from`);
      for (const field of ['latest_path', 'latest_referrer_path', 'engagement_time_msec'])
        expect(query.sql).not.toContain(`"${field}"`);
      // Omitted OAuth query fields are not overwritten and cannot create a false boundary.
      if (_name === 'OAuth refresh') expect(query.sql).not.toContain('"utm_campaign"');
      if (_name === 'campaign change') expect(query.params).toContain('newsletter');
      if (_name === 'session change') expect(query.params).toContain(1712345999);
      if (_name === 'ad consent change')
        expect(query.params).toContain(
          JSON.stringify({ ...analyticsContext.consent, adUserData: 'granted' }),
        );
    },
  );
});
