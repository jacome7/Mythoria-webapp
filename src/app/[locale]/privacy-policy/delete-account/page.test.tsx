import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DeleteAccountPage from './page';

let mockUserId = 'user_original';
const mockBalance = jest.fn();
jest.mock('@clerk/nextjs', () => ({
  useUser: () => ({
    isLoaded: true,
    user: { id: mockUserId, primaryEmailAddress: { emailAddress: 'reader@example.test' } },
  }),
}));
jest.mock('next-intl', () => ({
  useLocale: () => 'en-US',
  useTranslations: () => (key: string, values?: { amount: string }) => values?.amount ?? key,
}));
jest.mock('@/components/direct-payments/checkout-client', () => ({
  directBalance: () => mockBalance(),
  formatEuros: (amount: number) => '€' + (amount / 100).toFixed(2),
}));
const originalFetch = global.fetch;
beforeEach(() => {
  mockUserId = 'user_original';
  global.fetch = jest
    .fn()
    .mockResolvedValue({ status: 409, json: async () => ({ error: 'balance_changed' }) });
  jest.spyOn(window, 'alert').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
});

async function review(balanceCents: number) {
  mockBalance.mockResolvedValueOnce({ balanceCents });
  fireEvent.click(screen.getByText('loggedIn.deleteButton'));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('confirmation.emailLabel'), {
    target: { value: 'reader@example.test' },
  });
  return dialog;
}

it('requires explicit consent for the exact balance and clears consent after a stale quote', async () => {
  render(<DeleteAccountPage />);
  const dialog = await review(750);
  const confirm = dialog.getByText('confirmation.confirmDelete');
  expect(confirm).toBeDisabled();
  expect(dialog.getByRole('link')).toHaveAttribute('href', 'mailto:support@mythoria.pt');
  fireEvent.click(dialog.getByLabelText('€7.50'));
  fireEvent.click(confirm);
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith('errors.changed'));
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body)).toEqual({
    expectedBalanceCents: 750,
    expectedUserId: 'user_original',
    confirmForfeit: true,
  });
  const fresh = await review(850);
  expect(fresh.getByLabelText('€8.50')).not.toBeChecked();
  expect(fresh.getByText('confirmation.confirmDelete')).toBeDisabled();
});

it('discards the open confirmation when the active account changes', async () => {
  const { rerender } = render(<DeleteAccountPage />);
  const dialog = await review(0);
  expect(dialog.queryByRole('checkbox')).toBeNull();
  expect(dialog.getByText('confirmation.confirmDelete')).toBeEnabled();
  mockUserId = 'user_switched';
  rerender(<DeleteAccountPage />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(global.fetch).not.toHaveBeenCalled();
});
