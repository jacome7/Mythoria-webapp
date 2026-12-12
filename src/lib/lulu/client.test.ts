/** @jest-environment node */
import { createHmac } from 'node:crypto';
import {
  LuluAuthenticationError,
  LuluHttpError,
  LuluValidationError,
  ensureConfiguredLuluWebhook,
  ensureLuluWebhook,
  findLuluJob,
  getLuluCoverDimensions,
  getLuluJob,
  getLuluJobCosts,
  listLuluWebhooks,
  luluConfigured,
  prepareLuluQuote,
  quoteLuluOrder,
  quoteLuluOrderOptions,
  resetLuluWebhookCacheForTests,
  submitLuluJob,
  subscribeLuluWebhook,
  validateLuluFile,
  validateLuluFileDetailed,
  verifyLuluWebhook,
} from './client';
const input = {
  externalId: 'order-fixture',
  copies: 2,
  podPackageId: 'fixture',
  pageCount: 48,
  shippingAddress: {
    name: 'Test',
    street1: 'Rua',
    city: 'Porto',
    country_code: 'PT',
    postcode: '4000-001',
    email: 'test@example.org',
    phone_number: '123456789',
  },
  interiorUrl: 'https://example.org/interior',
  coverUrl: 'https://example.org/cover',
};
const calls: string[] = [];
let respond: (url: string, body: Record<string, unknown>) => unknown;
const original = global.fetch;
beforeAll(() => {
  Object.assign(process.env, {
    LULU_PRINT_ENVIRONMENT: 'sandbox',
    LULU_PRINT_CLIENT_KEY: 'fixture',
    LULU_PRINT_CLIENT_SECRET: 'test-only',
    LULU_PRINT_CONTACT_EMAIL: 'test@example.org',
  });
  global.fetch = jest.fn(async (url, opts) => {
    const target = String(url);
    calls.push(target);
    const value = target.endsWith('/token')
      ? { access_token: 'test', expires_in: 600 }
      : respond(target, opts?.body ? JSON.parse(String(opts.body)) : {});
    return Response.json(value);
  });
});
beforeEach(() => {
  calls.length = 0;
});
afterAll(() => {
  global.fetch = original;
});
it('distinguishes a credential outage from an uncertain print-job POST', async () => {
  const key = process.env.LULU_PRINT_CLIENT_KEY;
  process.env.LULU_PRINT_CLIENT_KEY = 'auth-failure-fixture';
  (global.fetch as jest.Mock).mockResolvedValueOnce(Response.json({}, { status: 503 }));
  try {
    await expect(
      submitLuluJob({ ...input, shippingLevel: 'GROUND', title: 'Fixture' }),
    ).rejects.toBeInstanceOf(LuluAuthenticationError);
    expect(global.fetch).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/token$/),
      expect.anything(),
    );
  } finally {
    process.env.LULU_PRINT_CLIENT_KEY = key;
  }
});
it('compares landed costs for traceable services and validates both PDFs without creating a job', async () => {
  respond = (url, body) => {
    if (url.endsWith('/shipping-options/'))
      return [
        { level: 'MAIL', traceable: false },
        { level: 'GROUND', traceable: true },
        { level: 'EXPRESS', traceable: true },
      ];
    if (url.endsWith('/print-job-cost-calculations/'))
      return {
        currency: 'EUR',
        total_cost_incl_tax: body.shipping_option === 'GROUND' ? '12.34' : '29.70',
      };
    if (url.endsWith('/9/'))
      return { id: 9, status: 'NORMALIZED', page_count: 48, valid_pod_package_ids: ['fixture'] };
    return { id: 9 };
  };
  await expect(prepareLuluQuote(input)).resolves.toEqual({
    shippingLevel: 'GROUND',
    totalEur: 12.34,
  });
  expect(calls.filter((u) => u.endsWith('/print-job-cost-calculations/'))).toHaveLength(2);
  expect(calls.some((u) => u.includes('/print-jobs/'))).toBe(false);
});
it('uses the exact 33-page square count for dimensions, cover validation and pricing', async () => {
  const square = { ...input, podPackageId: '0850X0850FCPRECW080CW444MXX', pageCount: 33 };
  respond = (url, body) => {
    if (url.endsWith('/cover-dimensions/')) {
      expect(body).toEqual({
        pod_package_id: square.podPackageId,
        interior_page_count: 33,
        unit: 'pt',
      });
      return { width: '1368.2', height: '738' };
    }
    if (url.endsWith('/validate-cover/')) {
      expect(body).toEqual({
        pod_package_id: square.podPackageId,
        interior_page_count: 33,
        source_url: square.coverUrl,
      });
      return { id: 9 };
    }
    if (url.endsWith('/validate-cover/9/')) return { id: 9, status: 'NORMALIZED' };
    expect(body.line_items).toEqual([
      { pod_package_id: square.podPackageId, quantity: square.copies, page_count: 33 },
    ]);
    return url.endsWith('/shipping-options/')
      ? [{ level: 'GROUND', traceable: true }]
      : { currency: 'EUR', total_cost_incl_tax: '25.30' };
  };
  await expect(getLuluCoverDimensions(square)).resolves.toEqual({ width: 1368.2, height: 738 });
  await expect(validateLuluFile('cover', { ...square, sourceUrl: square.coverUrl })).resolves.toBe(
    '9',
  );
  await expect(quoteLuluOrder(square)).resolves.toMatchObject({ totalEur: 25.3 });
});
it.each([
  [33, ['0850X0850.FC.PRE.CW.080CW444.MXX'], true],
  [34, ['0850X0850.FC.PRE.CW.080CW444.MXX'], false],
  [33, ['other'], false],
  [33, undefined, false],
] as const)(
  'requires the normalized square count and package (%i, %j)',
  async (pageCount, packages, accepted) => {
    respond = (url) =>
      url.endsWith('/validate-interior/9/')
        ? { id: 9, status: 'NORMALIZED', page_count: pageCount, valid_pod_package_ids: packages }
        : { id: 9 };
    const result = validateLuluFile('interior', {
      sourceUrl: input.interiorUrl,
      podPackageId: '0850X0850FCPRECW080CW444MXX',
      pageCount: 33,
      requirePackageMatch: true,
    });
    if (accepted) await expect(result).resolves.toBe('9');
    else await expect(result).rejects.toThrow('LULU_INTERIOR_MISMATCH');
  },
);
it('holds a destination without tracked shipping', async () => {
  respond = () => [{ level: 'MAIL', traceable: false }];
  await expect(quoteLuluOrder(input)).rejects.toThrow('NO_TRACKED_SHIPPING');
});
it('quotes a tracked service when the suggested city differs only in capitalization', async () => {
  respond = (u) =>
    u.endsWith('/shipping-options/')
      ? [{ level: 'GROUND', traceable: true }]
      : {
          currency: 'EUR',
          total_cost_incl_tax: '8.08',
          shipping_address: {
            suggested_address: { city: input.shippingAddress.city.toUpperCase() },
          },
        };
  await expect(quoteLuluOrder(input)).resolves.toMatchObject({
    shippingLevel: 'GROUND',
    totalEur: 8.08,
  });
});
it('selects the lowest full price and earliest latest delivery across tracked EUR rates', async () => {
  respond = (url, body) => {
    expect(body.currency).toBe('EUR');
    if (url.endsWith('/shipping-options/')) {
      return [
        {
          level: 'EXPRESS',
          traceable: true,
          min_delivery_date: '2026-12-03',
          max_delivery_date: '2026-12-04',
          transit_time: 2,
        },
        {
          level: 'EXPEDITED',
          traceable: true,
          min_delivery_date: '2026-12-02',
          max_delivery_date: '2026-12-05',
          transit_time: 1,
        },
        {
          level: 'GROUND',
          traceable: true,
          min_delivery_date: '2026-12-07',
          max_delivery_date: '2026-12-09',
        },
        {
          level: 'MAIL',
          traceable: false,
          min_delivery_date: '2026-12-01',
          max_delivery_date: '2026-12-02',
        },
      ];
    }
    const totals: Record<string, [string, string]> = {
      GROUND: ['14.25', '12.50'],
      EXPEDITED: ['14.70', '12.40'],
      EXPRESS: ['22.90', '19.00'],
    };
    const [inclTax, exclTax] = totals[String(body.shipping_option)];
    expect(body.shipping_address).toEqual(input.shippingAddress);
    return { currency: 'EUR', total_cost_incl_tax: inclTax, total_cost_excl_tax: exclTax };
  };
  const { cheapest, fastest, options } = await quoteLuluOrderOptions(input);
  expect(options.map((option) => option.shippingLevel)).toEqual(['GROUND', 'EXPEDITED', 'EXPRESS']);
  expect(cheapest).toEqual({
    shippingLevel: 'GROUND',
    totalEur: 14.25,
    estimatedArrival: { earliest: '2026-12-07', latest: '2026-12-09' },
  });
  expect(fastest).toEqual({
    shippingLevel: 'EXPRESS',
    totalEur: 22.9,
    estimatedArrival: { earliest: '2026-12-03', latest: '2026-12-04' },
  });
});
it('keeps tracked rates with missing, invalid, or reversed dates without inventing an estimate', async () => {
  respond = (url) =>
    url.endsWith('/shipping-options/')
      ? [
          { level: 'GROUND', traceable: true, min_delivery_date: '2026-12-01', transit_time: 1 },
          {
            level: 'EXPRESS',
            traceable: true,
            min_delivery_date: '2026-11-31',
            max_delivery_date: '2026-12-02',
          },
          {
            level: 'EXPEDITED',
            traceable: true,
            min_delivery_date: '2026-12-04',
            max_delivery_date: '2026-12-02',
          },
        ]
      : { currency: 'EUR', total_cost_incl_tax: '10.00' };
  const quotes = await quoteLuluOrderOptions(input);
  expect(quotes.fastest).toBeUndefined();
  expect(quotes.options).toEqual([
    { shippingLevel: 'EXPEDITED', totalEur: 10 },
    { shippingLevel: 'EXPRESS', totalEur: 10 },
    { shippingLevel: 'GROUND', totalEur: 10 },
  ]);
});
it('breaks equivalent tracked estimates by price and level, allowing one rate to be both choices', async () => {
  respond = (url, body) =>
    url.endsWith('/shipping-options/')
      ? ['GROUND', 'EXPRESS', 'EXPEDITED'].map((level) => ({
          level,
          traceable: true,
          min_delivery_date: '2026-12-02',
          max_delivery_date: '2026-12-02',
        }))
      : { currency: 'EUR', total_cost_incl_tax: body.shipping_option === 'GROUND' ? 15 : 10 };
  const { cheapest, fastest } = await quoteLuluOrderOptions(input);
  expect(cheapest.shippingLevel).toBe('EXPEDITED');
  expect(fastest).toEqual(cheapest);
});
it('blocks material address corrections', async () => {
  respond = (u) =>
    u.endsWith('/shipping-options/')
      ? [{ level: 'GROUND', traceable: true }]
      : {
          currency: 'EUR',
          total_cost_incl_tax: '8.08',
          shipping_address: { suggested_address: { city: 'Lisbon' } },
        };
  await expect(quoteLuluOrder(input)).rejects.toThrow('ADDRESS_CONFIRMATION_REQUIRED');
});
it('submits both source files inside one printable normalization request', async () => {
  respond = (_, body) => {
    expect(body.line_items).toEqual([
      {
        external_id: input.externalId + '-1',
        title: 'Fixture',
        quantity: input.copies,
        printable_normalization: {
          pod_package_id: input.podPackageId,
          interior: { source_url: input.interiorUrl },
          cover: { source_url: input.coverUrl },
        },
      },
    ]);
    return { id: 77, status: 'CREATED' };
  };
  await expect(
    submitLuluJob({ ...input, shippingLevel: 'GROUND', title: 'Fixture' }),
  ).resolves.toMatchObject({ id: '77' });
});
it('retains tracking from both job detail and the matching line status', async () => {
  respond = (url) =>
    url.endsWith('/status/')
      ? {
          name: 'SHIPPED',
          line_item_statuses: [
            {
              line_item_id: 456,
              name: 'SHIPPED',
              messages: {
                tracking_urls: 'https://example.org/shipped',
                tracking_id: 'abc',
                carrier_name: 'Carrier',
              },
            },
          ],
        }
      : {
          id: 77,
          status: 'IN_PRODUCTION',
          line_items: [
            {
              id: 456,
              external_id: 'order-fixture-1',
              tracking_urls: ['https://example.org/label'],
            },
          ],
        };
  await expect(getLuluJob('77')).resolves.toMatchObject({
    status: 'SHIPPED',
    tracking: expect.arrayContaining(['https://example.org/label', 'https://example.org/shipped']),
    lines: [expect.objectContaining({ id: '456', tracking_id: 'abc', carrier_name: 'Carrier' })],
  });
});
it('never retries a create following a lost response', async () => {
  respond = () => {
    throw new Error('connection closed');
  };
  await expect(
    submitLuluJob({ ...input, shippingLevel: 'GROUND', title: 'Fixture' }),
  ).rejects.toThrow();
  expect(calls.filter((u) => u.endsWith('/print-jobs/'))).toHaveLength(1);
});
it('requires an exact job and line reference on reconciliation', async () => {
  respond = () => ({
    results: [
      {
        id: 4,
        status: 'CREATED',
        external_id: 'order-fixture',
        line_items: [{ external_id: 'different' }],
      },
    ],
  });
  await expect(findLuluJob(input.externalId)).rejects.toThrow('RECONCILIATION_REQUIRED');
});
it('preserves the native pre-tax decimal from an unpaid job and the separate cost endpoint', async () => {
  const costs = {
    currency: 'USD',
    total_cost_incl_tax: '86.45',
    total_cost_excl_tax: '80.7900',
  };
  respond = (url) => {
    if (url.endsWith('/status/')) return { name: 'UNPAID' };
    if (url.endsWith('/costs/')) return costs;
    return { id: 4, status: { name: 'UNPAID' }, date_created: '2026-11-21T00:30:00+01:00', costs };
  };
  const summary = { currency: 'USD', total: 86.45, amountExclTax: '80.7900', fees: [] };
  await expect(getLuluJob('4')).resolves.toMatchObject({
    id: '4',
    status: 'UNPAID',
    createdAt: '2026-11-20T23:30:00.000Z',
    costs: summary,
  });
  await expect(getLuluJobCosts('4')).resolves.toEqual(summary);
});

it('reads the job identity even when its cost and creation date are unavailable', async () => {
  respond = (url) =>
    url.endsWith('/status/')
      ? { name: 'CREATED' }
      : { id: 4, status: 'CREATED', date_created: null, costs: { currency: 'EUR' } };
  await expect(getLuluJob('4')).resolves.toMatchObject({
    id: '4',
    status: 'CREATED',
    createdAt: undefined,
    costs: undefined,
  });
});
it('authenticates the raw bytes before parsing', async () => {
  const raw = Buffer.from('{"a": 1}');
  const signature = createHmac('sha256', 'test-only').update(raw).digest('hex');
  expect(await verifyLuluWebhook(raw, signature)).toBe(true);
  expect(await verifyLuluWebhook(Buffer.from('{"a":1}'), signature)).toBe(false);
});
it('accepts Lulu odd-to-even single blank leaf normalization in validateLuluFileDetailed and preserves detail on rejection', async () => {
  respond = (url) =>
    url.endsWith('/validate-interior/9/')
      ? {
          id: 9,
          status: 'NORMALIZED',
          source_page_count: 33,
          page_count: 34,
          valid_pod_package_ids: ['0850X0850.FC.PRE.CW.080CW444.MXX'],
          warnings: ['Added 1 blank page to match duplex binding'],
        }
      : { id: 9 };
  await expect(
    validateLuluFileDetailed('interior', {
      sourceUrl: input.interiorUrl,
      podPackageId: '0850X0850.FC.PRE.CW.080CW444.MXX',
      pageCount: 33,
      requirePackageMatch: true,
    }),
  ).resolves.toEqual({
    id: '9',
    sourcePageCount: 33,
    normalizedPageCount: 34,
    addedBlankPages: 1,
    warnings: ['Added 1 blank page to match duplex binding'],
  });

  respond = (url) =>
    url.endsWith('/validate-cover/10/')
      ? {
          id: 10,
          status: 'ERROR',
          errors: ['Fonts not embedded at https://secret.example/file.pdf'],
        }
      : { id: 10 };
  await expect(
    validateLuluFileDetailed('cover', {
      sourceUrl: input.coverUrl,
      podPackageId: '0850X0850.FC.PRE.CW.080CW444.MXX',
      pageCount: 34,
    }),
  ).rejects.toThrow(LuluValidationError);
});
it('extracts optional cost breakdown fields in quoteLuluOrder without changing minimal responses', async () => {
  respond = (url) =>
    url.endsWith('/shipping-options/')
      ? [{ level: 'GROUND', traceable: true }]
      : {
          currency: 'EUR',
          total_cost_incl_tax: '28.50',
          total_tax: '2.10',
          line_item_costs: [{ total_cost_excl_tax: '18.40' }],
          shipping_cost: { total_cost_excl_tax: '8.00' },
        };
  await expect(quoteLuluOrder(input)).resolves.toEqual({
    shippingLevel: 'GROUND',
    totalEur: 28.5,
    printCostExclTaxEur: 18.4,
    shippingCostExclTaxEur: 8.0,
    totalTaxEur: 2.1,
  });
});
it('sanitizes URLs and emails from LuluHttpError detail', async () => {
  const savedFetch = global.fetch;
  global.fetch = (async (u: RequestInfo | URL) => {
    const url = String(u);
    if (url.includes('/protocol/openid-connect/token'))
      return new Response(JSON.stringify({ access_token: 'tok', expires_in: 300 }), {
        status: 200,
      });
    return new Response(
      'Bad url https://storage.googleapis.com/secret?sig=1 for user@example.com',
      {
        status: 400,
      },
    );
  }) as typeof fetch;
  try {
    await quoteLuluOrder(input);
    throw new Error('expected failure');
  } catch (error) {
    expect(error).toBeInstanceOf(LuluHttpError);
    expect((error as LuluHttpError).status).toBe(400);
    expect((error as LuluHttpError).detail).toContain('[url]');
    expect((error as LuluHttpError).detail).toContain('[email]');
    expect((error as LuluHttpError).detail).not.toContain('secret');
  } finally {
    global.fetch = savedFetch;
  }
});

it('requires LULU_PRINT_CLIENT_SECRET directly across sandbox and production', async () => {
  const prevEnv = process.env.LULU_PRINT_ENVIRONMENT;
  const prevSecret = process.env.LULU_PRINT_CLIENT_SECRET;
  const prevKey = process.env.LULU_PRINT_CLIENT_KEY;
  try {
    process.env.LULU_PRINT_ENVIRONMENT = 'production';
    process.env.LULU_PRINT_CLIENT_KEY = 'prod-key';
    process.env.LULU_PRINT_CLIENT_SECRET = 'prod-secret';

    expect(luluConfigured()).toBe(true);
    const raw = Buffer.from('{"event":"PRINT_JOB_STATUS_CHANGED"}');
    const sig = createHmac('sha256', 'prod-secret').update(raw).digest('hex');
    await expect(verifyLuluWebhook(raw, sig)).resolves.toBe(true);

    delete process.env.LULU_PRINT_CLIENT_SECRET;
    expect(luluConfigured()).toBe(false);
    await expect(quoteLuluOrder(input)).rejects.toThrow('LULU_CREDENTIALS_REQUIRED');
  } finally {
    process.env.LULU_PRINT_ENVIRONMENT = prevEnv;
    if (prevSecret === undefined) delete process.env.LULU_PRINT_CLIENT_SECRET;
    else process.env.LULU_PRINT_CLIENT_SECRET = prevSecret;
    process.env.LULU_PRINT_CLIENT_KEY = prevKey;
  }
});

it('registers and reactivates Lulu PRINT_JOB_STATUS_CHANGED webhooks via API', async () => {
  const prevBaseUrl = process.env.NEXT_PUBLIC_BASE_URL;
  resetLuluWebhookCacheForTests();
  try {
    const callbackUrl = 'https://mythoria.pt/api/print/lulu/webhook';
    respond = () => ({ results: [], next: null });
    expect(await listLuluWebhooks()).toEqual([]);

    respond = (url) => {
      if (url.endsWith('/webhooks/')) {
        return {
          id: 'wh-1',
          url: callbackUrl,
          topics: ['PRINT_JOB_STATUS_CHANGED'],
          is_active: true,
        };
      }
      return {};
    };
    const sub = await subscribeLuluWebhook(callbackUrl);
    expect(sub).toEqual({
      id: 'wh-1',
      url: callbackUrl,
      topics: ['PRINT_JOB_STATUS_CHANGED'],
      is_active: true,
    });

    let patchCalled = false;
    respond = (url) => {
      if (url.endsWith('/webhooks/')) {
        return {
          results: [
            {
              id: 'wh-1',
              url: callbackUrl,
              topics: ['PRINT_JOB_STATUS_CHANGED'],
              is_active: false,
            },
          ],
          next: null,
        };
      }
      if (url.endsWith('/webhooks/wh-1/')) {
        patchCalled = true;
        return {
          id: 'wh-1',
          url: callbackUrl,
          topics: ['PRINT_JOB_STATUS_CHANGED'],
          is_active: true,
        };
      }
      return {};
    };
    const ensured = await ensureLuluWebhook(callbackUrl);
    expect(patchCalled).toBe(true);
    expect(ensured).toMatchObject({ action: 'updated', webhook: { id: 'wh-1', is_active: true } });

    process.env.NEXT_PUBLIC_BASE_URL = 'http://localhost:3000';
    await expect(ensureConfiguredLuluWebhook()).resolves.toBeNull();

    process.env.NEXT_PUBLIC_BASE_URL = 'https://mythoria.pt';
    const registered = await ensureConfiguredLuluWebhook();
    expect(registered).toMatchObject({ id: 'wh-1', is_active: true });
    // Cached within TTL
    await expect(ensureConfiguredLuluWebhook()).resolves.toBeNull();
  } finally {
    if (prevBaseUrl === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = prevBaseUrl;
    resetLuluWebhookCacheForTests();
  }
});
