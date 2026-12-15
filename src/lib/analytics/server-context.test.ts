/** @jest-environment node */

const selectMock = jest.fn();

jest.mock('@/db', () => ({
  db: { select: (...args: unknown[]) => selectMock(...args) },
}));

import { resolveServerAnalyticsContext } from './server-context';

const grantTime = Date.now();
const grantedCookie = encodeURIComponent(
  JSON.stringify({ state: { analytics_storage: 'granted' }, version: 3, timestamp: grantTime }),
);

function mockAttributions(rows: unknown[]) {
  const limit = jest.fn().mockResolvedValue(rows);
  selectMock.mockReturnValue({
    from: jest.fn(() => ({
      where: jest.fn(() => ({
        limit,
        orderBy: jest.fn(() => ({ limit })),
      })),
    })),
  });
}

describe('resolveServerAnalyticsContext', () => {
  beforeEach(() => jest.clearAllMocks());

  it('uses the explicit consented browser receipt', async () => {
    mockAttributions([
      {
        attributionId: 'attribution-1',
        clientId: '123.456',
        sessionId: 1712345678,
        authorId: 'author-1',
        consentVersion: 3,
        consentChoiceAt: new Date(grantTime),
        primaryIntent: 'grandparents',
        consent: {
          analyticsStorage: 'granted',
          adUserData: 'denied',
          adPersonalization: 'denied',
        },
      },
    ]);

    await expect(
      resolveServerAnalyticsContext({
        attributionId: 'attribution-1',
        authorId: 'author-1',
        storedConsentValue: grantedCookie,
        browserContext: {
          clientId: '123.456',
          sessionId: 1712345678,
          consent: {
            analyticsStorage: 'granted',
            adUserData: 'denied',
            adPersonalization: 'denied',
          },
        },
      }),
    ).resolves.toMatchObject({
      attributionId: 'attribution-1',
      consent: {
        analyticsStorage: 'granted',
        adUserData: 'denied',
        adPersonalization: 'denied',
      },
      context: { clientId: '123.456', sessionId: 1712345678 },
    });
  });

  it('keeps immutable first-touch intent when browser context reports a later intent', async () => {
    mockAttributions([
      {
        attributionId: 'attribution-1',
        clientId: '123.456',
        sessionId: 1712345678,
        authorId: 'author-1',
        consentVersion: 3,
        consentChoiceAt: new Date(grantTime),
        firstPrimaryIntent: 'grandparents',
        primaryIntent: 'romance',
        consent: {
          analyticsStorage: 'granted',
          adUserData: 'denied',
          adPersonalization: 'denied',
        },
      },
    ]);

    await expect(
      resolveServerAnalyticsContext({
        attributionId: 'attribution-1',
        authorId: 'author-1',
        storedConsentValue: grantedCookie,
        browserContext: {
          clientId: '123.456',
          sessionId: 1712345678,
          primaryIntent: 'romance',
          consent: {
            analyticsStorage: 'granted',
            adUserData: 'denied',
            adPersonalization: 'denied',
          },
        },
      }),
    ).resolves.toMatchObject({
      primaryIntent: 'grandparents',
      context: { primaryIntent: 'grandparents' },
    });
  });

  it.each([undefined, 456, 123])('requires a confirmed checkout session: %s', async (sessionId) => {
    const consent = {
      analyticsStorage: 'granted',
      adUserData: 'denied',
      adPersonalization: 'denied',
    };
    mockAttributions([
      {
        authorId: 'author-1',
        consentVersion: 3,
        consentChoiceAt: new Date(grantTime),
        attributionId: 'receipt',
        clientId: '123.456',
        sessionId: 123,
        consent,
      },
    ]);
    const result = await resolveServerAnalyticsContext({
      authorId: 'author-1',
      storedConsentValue: grantedCookie,
      attributionId: 'receipt',
      requireMatchingSession: true,
      browserContext: { clientId: '123.456', sessionId, consent },
    });
    expect(result.context?.sessionId).toBe(sessionId === 123 ? 123 : undefined);
    expect(result.attributionId).toBe(sessionId === 123 ? 'receipt' : undefined);
  });

  it('does not reuse stored attribution after analytics consent is denied', async () => {
    mockAttributions([{ attributionId: 'attribution-1', clientId: '123.456' }]);

    await expect(
      resolveServerAnalyticsContext({
        authorId: 'author-1',
        storedConsentValue: encodeURIComponent(
          JSON.stringify({ state: { analytics_storage: 'denied' }, timestamp: Date.now() }),
        ),
      }),
    ).resolves.toEqual({});
    expect(selectMock).not.toHaveBeenCalled();
  });

  it('does not mix page or engagement context from a different browser identity', async () => {
    mockAttributions([
      {
        attributionId: 'attribution-1',
        clientId: '123.456',
        authorId: 'author-1',
        consentVersion: 3,
        consentChoiceAt: new Date(grantTime),
        sessionId: 123,
        latestPath: '/en-US/pricing',
        engagementTimeMsec: 100,
        consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
      },
    ]);
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const result = await resolveServerAnalyticsContext({
        attributionId: 'attribution-1',
        authorId: 'author-1',
        storedConsentValue: grantedCookie,
        browserContext: {
          clientId: '999.888',
          sessionId: 456,
          pageLocation: 'https://mythoria.pt/en-US/other',
          engagementTimeMsec: 999,
          primaryIntent: 'romance',
          consent: {
            analyticsStorage: 'granted',
            adUserData: 'denied',
            adPersonalization: 'denied',
          },
        },
      });
      expect(result.context).toBeUndefined();
      expect(result.consent?.actionGrantMs).toBeNull();
      expect(result.attributionId).toBeUndefined();
      expect(result.primaryIntent).toBeUndefined();
    } finally {
      warning.mockRestore();
    }
  });

  it('does not accept a stale browser context after analytics consent is denied', async () => {
    await expect(
      resolveServerAnalyticsContext({
        authorId: 'author-1',
        browserContext: {
          clientId: '123.456',
          consent: {
            analyticsStorage: 'granted',
            adUserData: 'granted',
            adPersonalization: 'granted',
          },
        },
        storedConsentValue: encodeURIComponent(
          JSON.stringify({ state: { analytics_storage: 'denied' }, timestamp: Date.now() }),
        ),
      }),
    ).resolves.toEqual({});
    expect(selectMock).not.toHaveBeenCalled();
  });

  it.each([
    { clientId: 'fp.pending', sessionId: null },
    { authorId: 'another-author' },
    { consentChoiceAt: new Date(grantTime - 1) },
    { sessionId: Math.floor(Date.now() / 1000) - 3600 },
  ])('does not queue a stale or unrelated identity %j', async (changes) => {
    mockAttributions([
      {
        attributionId: 'receipt',
        authorId: 'owner',
        consentVersion: 3,
        consentChoiceAt: new Date(grantTime),
        clientId: '123.456',
        sessionId: Math.floor(Date.now() / 1000),
        consent: { analyticsStorage: 'granted' },
        ...changes,
      },
    ]);
    const result = await resolveServerAnalyticsContext({
      authorId: 'owner',
      attributionId: 'receipt',
      storedConsentValue: grantedCookie,
    });
    expect(result.context).toBeUndefined();
    expect(result.attributionId).toBeUndefined();
    expect(result.consent?.actionGrantMs).toBeNull();
  });

  it('preserves granted consent while attribution context is still unavailable', async () => {
    mockAttributions([]);

    await expect(
      resolveServerAnalyticsContext({
        authorId: 'author-1',
        storedConsentValue: grantedCookie,
      }),
    ).resolves.toEqual({
      consent: {
        actionGrantMs: null,
        analyticsStorage: 'granted',
        adUserData: 'denied',
        adPersonalization: 'denied',
      },
    });
  });
});
