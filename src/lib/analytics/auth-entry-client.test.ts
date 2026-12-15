import {
  beginAuthEntry,
  clearPreparedAuthEntry,
  prepareAuthEntry,
  startRegistration,
} from './auth-entry-client';
import { getGoogleAnalyticsContext } from '@/lib/analytics';
import { captureAnalyticsAttribution } from './receipt-client';

let mockGrant = 123;
jest.mock('@/lib/analytics', () => ({ getGoogleAnalyticsContext: jest.fn() }));
jest.mock('@/lib/consent', () => ({
  getStoredConsent: () => ({ timestamp: mockGrant, state: { analytics_storage: 'granted' } }),
}));
jest.mock('./receipt-client', () => ({
  captureAnalyticsAttribution: jest.fn(),
  hasPendingAnalyticsWithdrawal: () => false,
}));
const reference = '00000000-0000-4000-8000-000000000001';
const pair = {
  clientId: '123.456',
  sessionId: 123,
  consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
} as const;
const post = jest.fn();
const originalFetch = global.fetch;
beforeEach(() => {
  mockGrant = 123;
  clearPreparedAuthEntry();
  jest.resetAllMocks();
  window.history.replaceState(null, '', '/en-US');
  global.fetch = post.mockResolvedValue({ status: 200, json: async () => ({ reference }) });
  jest.mocked(getGoogleAnalyticsContext).mockResolvedValue(pair);
  jest.mocked(captureAnalyticsAttribution).mockResolvedValue(true);
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

it('shares a neutral preparation with the click and activates only on signup', async () => {
  await Promise.all([prepareAuthEntry(mockGrant, pair), beginAuthEntry('prepare')]);
  expect(post).toHaveBeenCalledTimes(1);
  expect(getGoogleAnalyticsContext).toHaveBeenCalledWith(
    expect.objectContaining({ forceRefresh: true }),
  );
  expect(JSON.parse(post.mock.calls[0][1].body)).toMatchObject({
    action: 'prepare',
    analyticsContext: pair,
  });
  expect(await startRegistration(reference)).toBe(reference);
  expect(JSON.parse(post.mock.calls[1][1].body)).toMatchObject({
    action: 'signup',
    authReference: reference,
  });
});

it('retries a transient failure with the identical binding on a direct signup', async () => {
  window.history.replaceState(null, '', '/en-US/sign-up');
  post.mockResolvedValueOnce({ status: 503 });
  expect(await startRegistration()).toBe(reference);
  expect(getGoogleAnalyticsContext).not.toHaveBeenCalled();
  expect(post.mock.calls[0][1].body).toBe(post.mock.calls[1][1].body);
  expect(JSON.parse(post.mock.calls[0][1].body)).toMatchObject({
    useExistingReceipt: true,
    action: 'signup',
  });
});

it('does not reuse a preparation after the grant or session changes', async () => {
  await prepareAuthEntry(mockGrant, pair);
  mockGrant++;
  await beginAuthEntry('prepare');
  jest.mocked(getGoogleAnalyticsContext).mockResolvedValue({ ...pair, sessionId: 456 });
  await beginAuthEntry('prepare');
  expect(post).toHaveBeenCalledTimes(3);
  expect(captureAnalyticsAttribution).toHaveBeenCalledTimes(2);
});

it('allows a receipt to finish after the old navigation deadline', async () => {
  jest.useFakeTimers();
  jest
    .mocked(captureAnalyticsAttribution)
    .mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(true), 850)));
  const result = beginAuthEntry('prepare');
  await jest.advanceTimersByTimeAsync(900);
  expect(await result).toBe(reference);
});
