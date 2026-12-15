import { render, screen } from '@testing-library/react';
import PreviousCheckout from './page';
let mockQuery: string;
jest.mock('next-intl', () => ({
  useLocale: () => 'pt-PT',
  useTranslations: () => (key: string) => key,
}));
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockQuery) }));
const saved = global.fetch;
afterEach(() => {
  global.fetch = saved;
});
it('links old bookmarks to direct pricing without fetching packages', () => {
  mockQuery = '';
  global.fetch = jest.fn();
  render(<PreviousCheckout />);
  expect(screen.getByRole('link')).toHaveAttribute('href', '/pt-PT/pricing');
  expect(fetch).not.toHaveBeenCalled();
});
it.each([
  ['failed', 'failed'],
  ['expired', 'paymentExpired'],
  ['cancelled', 'paymentCancelled'],
])('recovers %s sessions only via status', async (status, label) => {
  mockQuery = 'payment=stripe_success&session_id=cs_example';
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ status }) });
  render(<PreviousCheckout />);
  expect(await screen.findByText(label)).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith(
    '/api/payments/stripe/session?sessionId=cs_example',
    expect.objectContaining({ cache: 'no-store' }),
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('link')).toHaveAttribute('href', '/pt-PT/credits-and-payments');
});
