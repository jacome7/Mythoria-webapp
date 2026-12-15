import { NextRequest } from 'next/server';
import { POST } from './route';
import { buildMeasurementProtocolPayload } from '@/lib/analytics/ga4';

const mockAuth = jest.fn();
const mockResolve = jest.fn();
const mockEnabled = jest.fn();
const mockInsert = jest.fn();
const receipt = '00000000-0000-4000-8000-000000000001';
const grant = Date.parse('2026-12-19T23:57:00Z');
const consent = encodeURIComponent(
  JSON.stringify({ version: 3, timestamp: grant, state: { analytics_storage: 'granted' } }),
);

jest.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth() }));
jest.mock('@/db', () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ authorId: 'author' }] }) }),
    }),
    insert: () => ({
      values: (value: unknown) => ({ onConflictDoNothing: () => mockInsert(value) }),
    }),
  },
}));
jest.mock('@/lib/analytics/server-context', () => ({
  resolveServerAnalyticsContext: (value: unknown) => mockResolve(value),
}));
jest.mock('@/lib/analytics/destinations', () => ({
  ...jest.requireActual('@/lib/analytics/destinations'),
  getServerAnalyticsDestination: () => mockEnabled(),
}));

function request(signal: unknown, site = 'same-origin', timestamp = grant) {
  return new NextRequest('https://mythoria.pt/api/analytics/checkout', {
    method: 'POST',
    headers: {
      'sec-fetch-site': site,
      'Content-Type': 'application/json',
      cookie: 'mythoria_attribution=' + receipt + '; mythoria_consent=' + consent,
    },
    body: JSON.stringify({ signal, grant: timestamp, engagement: 77 }),
  });
}
const quote = {
  name: 'print_quote_view',
  format: 'hardcover',
  tier: 'mail',
  destination: 'pt_mainland',
};

beforeEach(() => {
  jest
    .useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] })
    .setSystemTime(new Date('2026-12-19T23:59:59Z'));
  jest.resetAllMocks();
  mockAuth.mockResolvedValue({ userId: 'user', sessionId: 'session' });
  mockEnabled.mockReturnValue(true);
  mockResolve.mockResolvedValue({
    attributionId: receipt,
    context: { clientId: '123.456', sessionId: grant / 1000, pageLocation: 'private' },
    consent: {
      actionGrantMs: grant,
      analyticsStorage: 'granted',
      adUserData: 'denied',
      adPersonalization: 'denied',
    },
  });
});
afterEach(() => {
  jest.useRealTimers();
});

it.each([
  [quote, { deadline_eligible: true, offer_version: 'christmas_2026' }],
  [{ ...quote, destination: 'other' }, { deadline_eligible: false }],
  [
    { name: 'view_item', product: 'ebook' },
    { items: [expect.objectContaining({ item_id: 'direct_ebook' })] },
  ],
  [
    { name: 'add_shipping_info', format: 'softcover', tier: 'ground' },
    { shipping_tier: 'ground', items: [expect.objectContaining({ item_id: 'direct_print' })] },
  ],
  [
    { name: 'checkout_error', product: 'print', code: 'quote_changed' },
    { item_id: 'direct_print', error_code: 'quote_changed' },
  ],
])(
  'freezes %j once per selection and preserves it through the GA contract',
  async (signal, params) => {
    await POST(request(signal));
    await POST(request(signal));
    expect(mockInsert).toHaveBeenCalledTimes(2);
    const entry = mockInsert.mock.calls[0][0];
    expect(entry.dedupeKey).toEqual(mockInsert.mock.calls[1][0].dedupeKey);
    expect(entry.engagementTimeMsec).toBe(77);
    const payload = buildMeasurementProtocolPayload(entry);
    expect(payload?.events[0]).toMatchObject({ name: signal.name, params });
    expect(JSON.stringify(payload)).not.toMatch(
      /author|private|page_location|page_referrer|transaction_id|dedupeKey|actionGrantMs/,
    );
  },
);

it('ends eligibility at Lisbon midnight independently of the visitor clock', async () => {
  jest.setSystemTime(new Date('2026-12-20T00:00:00Z'));
  await POST(request(quote));
  expect(mockInsert.mock.calls[0][0].params).toMatchObject({
    deadline_eligible: false,
    offer_version: 'standard',
  });
});

it('rejects free text, commerce events, expired grants, cross-site, actor and missing receipts', async () => {
  await POST(request({ ...quote, postalCode: 'private' }));
  await POST(request({ name: 'checkout_error', product: 'print', code: 'private' }));
  await POST(request({ name: 'purchase' }));
  await POST(request(quote, 'same-origin', grant + 1));
  await POST(request(quote, 'cross-site'));
  mockEnabled.mockReturnValueOnce(false);
  await POST(request(quote));
  expect(mockAuth).not.toHaveBeenCalled();
  mockAuth.mockResolvedValueOnce({ userId: 'user', sessionId: 'session', actor: {} });
  await POST(request(quote));
  expect(mockResolve).not.toHaveBeenCalled();
  mockResolve.mockResolvedValueOnce({});
  await POST(request(quote));
  expect(mockInsert).not.toHaveBeenCalled();
});
