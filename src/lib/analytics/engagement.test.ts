import { observeEngagement, takeEngagement } from './engagement';
const mockConsent = jest.fn();
jest.mock('@/lib/consent', () => ({
  getStoredConsent: () => mockConsent(),
  CONSENT_UPDATED_EVENT: 'consent',
}));

it('counts only uninterrupted visible time once, without crossing grants or an idle session', () => {
  jest.useFakeTimers();
  const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  mockConsent.mockReturnValue({ state: { analytics_storage: 'granted' }, timestamp: 42 });
  const stop = observeEngagement();
  try {
    jest.advanceTimersByTime(725);
    expect(takeEngagement(42)).toBe(725);
    jest.advanceTimersByTime(40);
    expect(takeEngagement(42)).toBe(40);
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(502);
    expect(takeEngagement(42)).toBeUndefined();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(5);
    expect(takeEngagement(42)).toBe(5);
    mockConsent.mockReturnValue({ state: { analytics_storage: 'granted' }, timestamp: 43 });
    jest.advanceTimersByTime(100);
    expect(takeEngagement(43)).toBeUndefined();
    jest.advanceTimersByTime(1800000);
    expect(takeEngagement(43)).toBeUndefined();
  } finally {
    stop();
    jest.useRealTimers();
    visibility.mockRestore();
  }
});
