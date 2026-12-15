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
    window.localStorage.clear();
  });
  afterEach(() => {
    clearConsent();
    window.localStorage.clear();
  });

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

  it('keeps only the scope cutoff on network failure, retries after reload and waits before regrant', async () => {
    const denied = await import('./receipt-client');
    const cutoff = Date.now();
    global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    expect(await denied.revokeAnalyticsAttributionReceipt('analytics', cutoff)).toBe(false);
    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.getItem('mythoria:pending-withdrawal:analytics')).toBe(
      String(cutoff),
    );

    jest.resetModules();
    const consent = await import('@/lib/consent');
    const reloaded = await import('./receipt-client');
    expect(reloaded.hasPendingAnalyticsWithdrawal('analytics')).toBe(true);

    const acknowledgement = deferred<Response>();
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new Error('startup offline'))
      .mockReturnValueOnce(acknowledgement.promise)
      .mockResolvedValueOnce(captured());
    global.fetch = fetchMock;
    const stop = consent.observeConsentChanges();
    await Promise.resolve();
    window.dispatchEvent(new Event('online'));
    const preferences = { analytics: true, advertising: false };
    consent.saveConsent(consent.consentStateFromPreferences(preferences), preferences);
    const capture = reloaded.captureAnalyticsAttribution({});
    // The failed startup retry releases the queue. The online retry still holds the regrant.
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchMock.mock.calls.every(([url]) => url.endsWith('/revoke'))).toBe(true);
    expect(reloaded.hasPendingAnalyticsWithdrawal('analytics')).toBe(true);
    acknowledgement.resolve(response(true));
    try {
      expect(await capture).toBe(true);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        '/api/analytics/attribution/revoke',
        '/api/analytics/attribution/revoke',
        '/api/analytics/attribution',
      ]);
      expect(reloaded.hasPendingAnalyticsWithdrawal()).toBe(false);
      expect(window.localStorage.length).toBe(0);
    } finally {
      stop();
    }
  });
});
