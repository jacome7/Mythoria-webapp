import { observeCheckout } from './checkout-signal-client';
import { observeEngagement } from './engagement';
const mockConsent = jest.fn();
const mockPending = jest.fn();
jest.mock('@/lib/consent', () => ({
  getStoredConsent: () => mockConsent(),
  CONSENT_UPDATED_EVENT: 'consent',
}));
jest.mock('./receipt-client', () => ({ hasPendingAnalyticsWithdrawal: () => mockPending() }));

it('keeps observations first party and non-blocking, and refuses pauses, withdrawals and consent changes', () => {
  const savedFetch = global.fetch;
  const signal = { name: 'view_item', product: 'ebook' } as const;
  jest.useFakeTimers();
  mockConsent.mockReturnValue({ state: { analytics_storage: 'granted' }, timestamp: 42 });
  const stop = observeEngagement();
  const post = jest.fn().mockRejectedValue(new Error('offline'));
  global.fetch = post;
  try {
    jest.advanceTimersByTime(180);
    observeCheckout(signal);
    expect(post).toHaveBeenCalledWith(
      '/api/analytics/checkout',
      expect.objectContaining({
        method: 'POST',
        referrerPolicy: 'no-referrer',
        keepalive: true,
      }),
    );
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ signal, grant: 42, engagement: 180 });
    jest.advanceTimersByTime(100);
    document.body.dataset.analyticsPrivacyPaused = 'true';
    observeCheckout(signal);
    delete document.body.dataset.analyticsPrivacyPaused;
    mockPending.mockReturnValueOnce(true);
    observeCheckout(signal);
    mockConsent.mockReturnValue({ state: { analytics_storage: 'granted' }, timestamp: 43 });
    observeCheckout(signal);
    mockConsent.mockReturnValue(null);
    observeCheckout(signal);
    expect(post).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    jest.useRealTimers();
    global.fetch = savedFetch;
    delete document.body.dataset.analyticsPrivacyPaused;
  }
});
