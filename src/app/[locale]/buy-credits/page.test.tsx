import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import BuyCreditsPage from './page';
import { ANALYTICS_URL_CLEANED_EVENT } from '@/lib/analytics/destinations';

let mockSearch = new URLSearchParams('package=2');
const mockTranslate = (key: string) => key;
jest.mock('next-intl', () => ({ useLocale: () => 'pt-PT', useTranslations: () => mockTranslate }));
jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearch,
  useRouter: () => ({ push: jest.fn() }),
}));
jest.mock('@clerk/nextjs', () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) =>
    when === 'signed-out' ? children : null,
}));
jest.mock('@/components/CartView', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/PaymentSelector', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/PromotionCodeRedeemer', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/ScrollFadeIn', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/lib/analytics', () => ({
  trackCommerce: { viewItemList: jest.fn() },
  getGoogleAnalyticsContext: jest.fn(),
}));
const mockTrackOpenAiAdsEvent = jest.fn();
jest.mock('@/lib/openai-ads/pixel', () => ({
  trackOpenAiAdsEvent: (...args: unknown[]) => mockTrackOpenAiAdsEvent(...args),
}));
const catalogue = { packages: [{ id: 2, key: 'ten', credits: 10, price: 9 }] };
const originalFetch = global.fetch;
beforeEach(() => {
  mockTrackOpenAiAdsEvent.mockReset();
  window.history.replaceState(null, '', '/pt-PT/buy-credits');
  mockSearch = new URLSearchParams('package=2');
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => catalogue });
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

it('waits for package validation and preserves the selection in both auth links without paying', async () => {
  let resolveCatalogue!: (value: unknown) => void;
  global.fetch = jest.fn().mockReturnValue(
    new Promise((resolve) => {
      resolveCatalogue = resolve;
    }),
  );
  render(<BuyCreditsPage />);
  expect(screen.queryByRole('link', { name: 'signedOut.signIn' })).not.toBeInTheDocument();
  resolveCatalogue({ ok: true, json: async () => catalogue });
  for (const label of ['signedOut.signIn', 'signedOut.createAccount']) {
    const link = await screen.findByRole('link', { name: label });
    const entry = new URL(link.getAttribute('href')!, 'https://mythoria.pt');
    expect(entry.searchParams.get('redirect')).toBe('/pt-PT/buy-credits?package=2');
  }
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(global.fetch).toHaveBeenCalledWith('/api/pricing/credit-packages');
});
it.each(['2extra', '999'])('returns to normal package selection for invalid ID %s', async (id) => {
  mockSearch = new URLSearchParams({ package: id });
  render(<BuyCreditsPage />);
  const entry = new URL(
    (await screen.findByRole('link', { name: 'signedOut.signIn' })).getAttribute('href')!,
    'https://mythoria.pt',
  );
  expect(entry.searchParams.get('redirect')).toBe('/pt-PT/buy-credits');
});
it('offers catalogue retry without silently dropping the intended package', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, json: async () => catalogue });
  render(<BuyCreditsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'actions.tryAgain' }));
  await waitFor(() =>
    expect(screen.getByRole('link', { name: 'signedOut.signIn' })).toHaveAttribute(
      'href',
      '/pt-PT/sign-in?redirect=%2Fpt-PT%2Fbuy-credits%3Fpackage%3D2',
    ),
  );
});
it('cleans the checkout URL after validating the package without losing the auth return selection', async () => {
  window.history.replaceState(null, '', '/pt-PT/buy-credits?package=2');
  const cleaned = jest.fn();
  window.addEventListener(ANALYTICS_URL_CLEANED_EVENT, cleaned);
  try {
    render(<BuyCreditsPage />);
    expect(window.location.search).toBe('?package=2');
    const link = await screen.findByRole('link', { name: 'signedOut.signIn' });
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(link.getAttribute('href')).toContain('package%3D2');
    expect(cleaned).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener(ANALYTICS_URL_CLEANED_EVENT, cleaned);
  }
});

it('finalizes a confirmed payment without sending browser commerce conversions', async () => {
  jest.useFakeTimers();
  mockSearch = new URLSearchParams('payment=stripe_success&session_id=cs_test_1');
  window.history.replaceState(null, '', '/pt-PT/buy-credits?' + mockSearch.toString());
  global.fetch = jest.fn(async (url: string) =>
    String(url).startsWith('/api/payments/stripe/session')
      ? { ok: true, json: async () => ({ status: 'completed', amount: 900, orderId: 'order-1' }) }
      : { ok: true, json: async () => catalogue },
  ) as unknown as typeof fetch;
  try {
    render(<BuyCreditsPage />);
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(mockTrackOpenAiAdsEvent).not.toHaveBeenCalled();
  } finally {
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});
