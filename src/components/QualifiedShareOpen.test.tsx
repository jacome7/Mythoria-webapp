import { act, fireEvent, render } from '@testing-library/react';
import QualifiedShareOpen from './QualifiedShareOpen';

const mockConsent = jest.fn();
const mockEnsure = jest.fn();

jest.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/consent', () => ({
  getStoredConsent: () => mockConsent(),
  CONSENT_UPDATED_EVENT: 'mythoria:consent-updated',
}));
jest.mock('@/lib/analytics/receipt-client', () => ({
  ensureAnalyticsAttributionReceipt: () => mockEnsure(),
}));

function events() {
  return (global.fetch as jest.Mock).mock.calls.map(([, options]) => JSON.parse(options.body));
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  window.history.replaceState(
    {},
    '',
    '/en-US/p/example/chapter/1?utm_source=copy_link&utm_medium=referral&utm_campaign=story_share&utm_id=a1b2c3d4e5f6&utm_content=public',
  );
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  mockConsent.mockReturnValue({ timestamp: 1, state: { analytics_storage: 'granted' } });
  mockEnsure.mockResolvedValue(true);
  global.fetch = jest.fn().mockResolvedValue({ ok: true });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const advance = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

it('records a preview arrival while ignoring time and scroll as qualification', async () => {
  render(<QualifiedShareOpen publicSlug="example" />);
  fireEvent.scroll(document);
  await advance(15_000);
  expect(events().map(({ event }) => event)).toEqual(['open']);
});

it('requires both ten visible seconds and actual reader interaction', async () => {
  render(<QualifiedShareOpen publicSlug="example" reader={{ chapter: 1 }} />);
  await advance(10_000);
  expect(events().map(({ event }) => event)).toEqual(['open']);
  fireEvent.scroll(document);
  await advance(0);
  expect(events()).toHaveLength(1);
  fireEvent.wheel(document);
  fireEvent.scroll(document);
  await advance(0);
  expect(events()[1]).toMatchObject({
    event: 'qualified',
    reader: { chapter: 1 },
    interaction: 'scroll',
  });
  await advance(10_000);
  expect(events()).toHaveLength(2);
});

it('pauses the reading clock while hidden', async () => {
  render(<QualifiedShareOpen publicSlug="example" reader={{ chapter: 1 }} />);
  await advance(4_000);
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  fireEvent.scroll(document);
  await advance(20_000);
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  fireEvent.wheel(document);
  fireEvent.scroll(document);
  await advance(5_999);
  expect(events()).toHaveLength(1);
  await advance(1);
  expect(events()[1]).toMatchObject({ event: 'qualified' });
});

it('discards the pending reading measurement after withdrawal', async () => {
  render(<QualifiedShareOpen publicSlug="example" reader={{ chapter: 1 }} />);
  fireEvent.wheel(document);
  fireEvent.scroll(document);
  await advance(5_000);
  mockConsent.mockReturnValue({ timestamp: 2, state: { analytics_storage: 'denied' } });
  fireEvent(window, new Event('mythoria:consent-updated'));
  await advance(20_000);
  expect(events().map(({ event }) => event)).toEqual(['open']);
});

it('does not replay the preview or reader interaction when a visitor grants consent after arrival', async () => {
  mockConsent.mockReturnValue(null);
  render(<QualifiedShareOpen publicSlug="example" reader={{ chapter: 1 }} />);
  fireEvent.wheel(document);
  fireEvent.scroll(document);
  await advance(20_000);
  mockConsent.mockReturnValue({ timestamp: 2, state: { analytics_storage: 'granted' } });
  fireEvent(window, new Event('mythoria:consent-updated'));
  await advance(20_000);
  expect(events()).toHaveLength(0);
  expect(mockEnsure).not.toHaveBeenCalled();
});
