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

  it('retries the original capture once when the server clock is slightly behind', async () => {
    const consent = await import('@/lib/consent');
    const preferences = { analytics: true, advertising: false };
    consent.saveConsent(consent.consentStateFromPreferences(preferences), preferences);
    const client = await import('./receipt-client');
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        json: async () => ({ captured: false, retryAfterMs: 5 }),
      })
      .mockResolvedValue(captured());
    global.fetch = fetchMock;
    await expect(client.captureAnalyticsAttribution({ landingPath: '/pt-PT' })).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers).toEqual(fetchMock.mock.calls[0][1].headers);
    expect(fetchMock.mock.calls[1][1].body).toEqual(fetchMock.mock.calls[0][1].body);
  });

  it('coalesces slow captures and reuses the retry key after a lost response and reload', async () => {
    const consent = await import('@/lib/consent');
    const preferences = { analytics: true, advertising: false };
    consent.saveConsent(consent.consentStateFromPreferences(preferences), preferences);
    const first = await import('./receipt-client');
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(captured());
    global.fetch = fetchMock;
    await expect(
      Promise.all([first.captureAnalyticsAttribution({}), first.captureAnalyticsAttribution({})]),
    ).resolves.toEqual([false, false]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const key = fetchMock.mock.calls[0][1].headers['X-Receipt-Retry'];
    jest.resetModules();
    const next = await import('./receipt-client');
    await expect(next.captureAnalyticsAttribution({})).resolves.toBe(true);

    expect(key).toBeTruthy();
    expect(fetchMock.mock.calls.at(-1)![1].headers['X-Receipt-Retry']).toBe(key);
    expect(window.localStorage.getItem('mythoria:receipt-retry')).toBeNull();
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
