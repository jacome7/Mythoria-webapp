import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ManageCookiesButton from './ManageCookiesButton';
import {
  CONSENT_UPDATED_EVENT,
  getStoredConsent,
  getGrantedConsent,
  saveConsent,
} from '@/lib/consent';

jest.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

describe('ManageCookiesButton', () => {
  afterEach(() => {
    delete window.oaiq;
    jest.restoreAllMocks();
  });

  it('withdraws OpenAI Pixel consent before resetting the cookie choice', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    window.gtag = jest.fn();
    global.fetch = jest.fn(async () => new Response('{}')) as unknown as typeof fetch;
    const oaiq = Object.assign(jest.fn(), { q: [] });
    window.oaiq = oaiq;
    saveConsent(getGrantedConsent());
    const onWithdrawal = jest.fn(() => getStoredConsent());
    window.addEventListener(CONSENT_UPDATED_EVENT, onWithdrawal, { once: true });

    render(<ManageCookiesButton />);
    fireEvent.click(screen.getByRole('button', { name: 'manageCookies' }));
    expect(onWithdrawal).toHaveReturnedWith(null);

    await waitFor(() => expect(oaiq).toHaveBeenCalledWith('consent', false));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/analytics/attribution/revoke',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
  });
});
