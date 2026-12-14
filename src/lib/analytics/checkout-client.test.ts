import { startCheckout, type PendingCheckout } from '@/components/direct-payments/checkout-client';
import { getCheckoutAnalytics } from './checkout-client';

const mockConsent = jest.fn();
const mockCapture = jest.fn();
const mockContext = jest.fn();
jest.mock('@/lib/consent', () => ({ getStoredConsent: () => mockConsent() }));
jest.mock('@/lib/analytics', () => ({
  getGoogleAnalyticsContext: (...args: unknown[]) => mockContext(...args),
}));
jest.mock('./receipt-client', () => ({
  captureAnalyticsAttribution: (...args: unknown[]) => mockCapture(...args),
}));

const context = { clientId: '123.456', sessionId: 123 };
const consent = { timestamp: 1, state: { analytics_storage: 'granted' } };
const originalFetch = global.fetch;
const checkout = jest.fn();
const pending: PendingCheckout = {
  input: { product: 'image_edits' },
  action: { kind: 'image_edit', storyId: 'story', body: {} },
  requestKey: 'retry-key',
  returnPath: '/pt-PT/payment-return',
  expected: { priceCents: 250, walletCents: 100, stripeCents: 150 },
};
beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = checkout.mockResolvedValue({
    ok: true,
    json: async () => ({ checkoutUrl: 'checkout' }),
  });
  mockContext.mockResolvedValue(context);
  mockConsent.mockReturnValue(consent);
  mockCapture.mockResolvedValue(true);
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

it('refreshes the receipt before a split checkout and keeps identity out of saved inputs', async () => {
  await startCheckout(pending);
  expect(mockContext).toHaveBeenCalledWith({ forceRefresh: true, timeoutMs: 750 });
  expect(mockCapture).toHaveBeenCalledWith({ analyticsContext: context });
  expect(JSON.parse(checkout.mock.calls[0][1].body)).toMatchObject({
    requestKey: 'retry-key',
    analyticsContext: context,
  });
  expect(pending).not.toHaveProperty('analyticsContext');
});

it('skips measurement for a balance-only order or absent consent', async () => {
  await startCheckout({
    ...pending,
    expected: { priceCents: 250, walletCents: 250, stripeCents: 0 },
  });
  mockConsent.mockReturnValue(undefined);
  await startCheckout(pending);
  expect(mockContext).not.toHaveBeenCalled();
  expect(checkout).toHaveBeenCalledTimes(2);
});

it('drops identity if consent changes while the receipt is being captured', async () => {
  mockCapture.mockImplementation(async () => {
    mockConsent.mockReturnValue({ ...consent, timestamp: 2 });
    return true;
  });
  expect((await getCheckoutAnalytics()).analyticsContext).toBeUndefined();
});

it('continues without attribution if receipt capture stalls', async () => {
  jest.useFakeTimers();
  mockCapture.mockImplementation(() => new Promise(() => {}));
  const result = startCheckout(pending);
  await jest.advanceTimersByTimeAsync(750);
  await expect(result).resolves.toMatchObject({ checkoutUrl: 'checkout' });
  expect(JSON.parse(checkout.mock.calls[0][1].body)).not.toHaveProperty('analyticsContext');
});
