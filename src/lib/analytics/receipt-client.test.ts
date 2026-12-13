import { clearConsent } from '@/lib/consent';

jest.mock('./destinations', () => ({
  analyticsPrivacyPaused: () => false,
  getBrowserMeasurementId: () => undefined,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const captured = () => ({ ok: true, json: async () => ({ captured: true }) }) as Response;
const response = (ok: boolean) => ({ ok }) as Response;

describe('analytics receipt lifecycle', () => {
  beforeEach(() => {
    jest.resetModules();
    clearConsent();
  });
  afterEach(() => clearConsent());

  it('orders a withdrawal after an in-flight capture and before a new grant capture', async () => {
    const firstCapture = deferred<Response>();
    const withdrawal = deferred<Response>();
    const fetchMock = jest
      .fn()
      .mockReturnValueOnce(firstCapture.promise)
      .mockReturnValueOnce(withdrawal.promise)
      .mockResolvedValueOnce(captured());
    global.fetch = fetchMock;
    const consent = await import('@/lib/consent');
    const client = await import('./receipt-client');
    const set = (analytics: boolean) => {
      const preferences = { analytics, advertising: false };
      consent.saveConsent(consent.consentStateFromPreferences(preferences), preferences);
    };
    set(true);
    const old = client.captureAnalyticsAttribution({});
    await Promise.resolve();
    set(false);
    set(true);
    const current = client.captureAnalyticsAttribution({});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    firstCapture.resolve(captured());
    expect(await old).toBe(false);
    await Promise.resolve();
    expect(fetchMock.mock.calls[1][0]).toBe('/api/analytics/attribution/revoke');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    withdrawal.resolve(response(true));
    expect(await current).toBe(true);
    expect(fetchMock.mock.calls[2][0]).toBe('/api/analytics/attribution');
  });

  it('fails closed if revocation fails and retries it before capturing', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(response(false))
      .mockResolvedValueOnce(response(false))
      .mockResolvedValueOnce(response(true))
      .mockResolvedValueOnce(captured());
    const consent = await import('@/lib/consent');
    const client = await import('./receipt-client');
    const set = (analytics: boolean) => {
      const preferences = { analytics, advertising: false };
      consent.saveConsent(consent.consentStateFromPreferences(preferences), preferences);
    };
    set(true);
    set(false);
    set(true);
    expect(await client.captureAnalyticsAttribution({})).toBe(false);
    expect(await client.captureAnalyticsAttribution({})).toBe(true);
    expect(jest.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      '/api/analytics/attribution/revoke',
      '/api/analytics/attribution/revoke',
      '/api/analytics/attribution/revoke',
      '/api/analytics/attribution',
    ]);
  });
});
