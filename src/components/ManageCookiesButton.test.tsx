import { fireEvent, render, screen } from '@testing-library/react';
import ManageCookiesButton from './ManageCookiesButton';
import {
  clearConsent,
  CONSENT_PREFERENCES_REQUESTED_EVENT,
  getStoredConsent,
  getGrantedConsent,
  saveConsent,
} from '@/lib/consent';

jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

describe('ManageCookiesButton', () => {
  afterEach(() => clearConsent());

  it('opens the preferences without changing an existing choice', () => {
    saveConsent(getGrantedConsent());
    const before = getStoredConsent();
    const open = jest.fn();
    window.addEventListener(CONSENT_PREFERENCES_REQUESTED_EVENT, open, { once: true });

    render(<ManageCookiesButton />);
    fireEvent.click(screen.getByRole('button', { name: 'manageCookies' }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(getStoredConsent()).toEqual(before);
  });
});
