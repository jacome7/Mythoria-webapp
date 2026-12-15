import { fireEvent, render, screen } from '@testing-library/react';
import { TrustpilotInvitationPreference } from './TrustpilotInvitationPreference';
import { TrustpilotProvider } from './TrustpilotConfig';

jest.mock('next-intl', () => ({
  useLocale: () => 'pt-PT',
  useTranslations: () => (key: string) => key,
}));
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});
const response = (granted: boolean, revision = 'first') => ({
  ok: true,
  json: async () => ({ granted, revision, available: true }),
});
it('does not ask before launch, then opts in and withdraws independently of other email choices', async () => {
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(response(false))
    .mockResolvedValueOnce(response(true, 'next'))
    .mockResolvedValueOnce(response(false, 'revoked'));
  global.fetch = fetch;
  const control = <TrustpilotInvitationPreference storyId="sample" />;
  const { rerender } = render(control);
  expect(fetch).not.toHaveBeenCalled();
  rerender(
    <TrustpilotProvider
      config={{ homepage: false, collector: false, established: false, invitations: true }}
    >
      {control}
    </TrustpilotProvider>,
  );
  const box = await screen.findByRole('checkbox');
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  await screen.findByText('invitationSaved');
  expect(box).toBeChecked();
  expect(fetch).toHaveBeenLastCalledWith(
    '/api/profile/trustpilot?storyId=sample',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ granted: true, revision: 'first' }),
    }),
  );
  fireEvent.click(box);
  await screen.findByText('invitationWithdrawn');
  expect(box).not.toBeChecked();
});
it('leaves a saved grant visible on profile during a pause and reports failed withdrawal', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(response(true))
    .mockResolvedValueOnce({ ok: false });
  render(<TrustpilotInvitationPreference />);
  const box = await screen.findByRole('checkbox');
  fireEvent.click(box);
  await screen.findByText('invitationError');
  expect(box).toBeChecked();
});
