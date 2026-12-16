import { act, fireEvent, render, screen } from '@testing-library/react';
import { clearConsent, getStoredConsent, CONSENT_PREFERENCES_REQUESTED_EVENT } from '@/lib/consent';
import CookieConsentBanner from './CookieConsentBanner';

jest.mock('next-intl', () => ({
  useLocale: () => 'pt-PT',
  useTranslations: () => (key: string) => key,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

describe('CookieConsentBanner', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    clearConsent();
    window.gtag = jest.fn();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function showBanner() {
    render(<CookieConsentBanner />);
    await act(async () => jest.advanceTimersByTimeAsync(500));
  }

  it('persists an explicit rejection and allows the visitor to continue', async () => {
    await showBanner();
    fireEvent.click(screen.getByRole('button', { name: 'rejectAll' }));

    expect(getStoredConsent()).toMatchObject({
      version: 3,
      preferences: { analytics: false, advertising: false, trustpilot: false },
    });
  });

  it('persists an explicit accept-all choice', async () => {
    await showBanner();
    fireEvent.click(screen.getByRole('button', { name: 'acceptAll' }));

    expect(getStoredConsent()).toMatchObject({
      preferences: { analytics: true, advertising: true, trustpilot: true },
    });
    expect(window.gtag).not.toHaveBeenCalled();
  });

  it('offers exactly the three choices and opens management in place with current preferences', async () => {
    await showBanner();
    expect(screen.getAllByRole('button')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'acceptAll' }));
    act(() => window.dispatchEvent(new Event(CONSENT_PREFERENCES_REQUESTED_EVENT)));
    expect(screen.getByRole('checkbox', { name: /analyticsTitle/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /advertisingTitle/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /trustpilotTitle/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'closePreferences' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(getStoredConsent()?.preferences?.analytics).toBe(true);
  });

  it('supports independent analytics and advertising choices', async () => {
    await showBanner();
    fireEvent.click(screen.getByRole('button', { name: 'customize' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /analytics/ }));
    fireEvent.click(screen.getByRole('button', { name: 'savePreferences' }));

    expect(getStoredConsent()).toMatchObject({
      preferences: { analytics: true, advertising: false },
      state: {
        analytics_storage: 'granted',
        ad_storage: 'denied',
      },
    });
  });

  it('allows Trustpilot alone and lets the visitor withdraw it in cookie preferences', async () => {
    await showBanner();
    fireEvent.click(screen.getByRole('button', { name: 'customize' }));
    const trustpilot = screen.getByRole('checkbox', { name: /trustpilotTitle/ });
    expect(trustpilot).not.toBeChecked();
    fireEvent.click(trustpilot);
    fireEvent.click(screen.getByRole('button', { name: 'savePreferences' }));
    expect(getStoredConsent()?.preferences).toEqual({
      analytics: false,
      advertising: false,
      referrals: false,
      trustpilot: true,
    });

    act(() => window.dispatchEvent(new Event(CONSENT_PREFERENCES_REQUESTED_EVENT)));
    fireEvent.click(screen.getByRole('checkbox', { name: /trustpilotTitle/ }));
    fireEvent.click(screen.getByRole('button', { name: 'savePreferences' }));
    expect(getStoredConsent()?.preferences?.trustpilot).toBe(false);
  });
});
