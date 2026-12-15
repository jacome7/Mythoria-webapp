import {
  CONSENT_UPDATED_EVENT,
  clearConsent,
  consentStateFromPreferences,
  getDefaultConsent,
  getStoredConsent,
  saveConsent,
  observeConsentChanges,
} from './consent';

describe('versioned consent', () => {
  beforeEach(() => clearConsent());

  it('migrates the legacy cookie format when reading it', () => {
    document.cookie = `mythoria_consent=${encodeURIComponent(
      JSON.stringify({ state: getDefaultConsent(), timestamp: Date.now() }),
    )}; path=/`;

    expect(getStoredConsent()).toMatchObject({
      state: getDefaultConsent(),
      preferences: { analytics: false, advertising: false },
    });
  });

  it('stores independent analytics and advertising preferences in version 3', () => {
    const state = consentStateFromPreferences({ analytics: true, advertising: false });
    saveConsent(state, { analytics: true, advertising: false });

    expect(getStoredConsent()).toMatchObject({
      version: 3,
      state,
      preferences: { analytics: true, advertising: false },
    });
  });

  it('reads the authoritative cookie when a different tab signals a choice', () => {
    const listener = jest.fn();
    const stop = observeConsentChanges();
    window.addEventListener(CONSENT_UPDATED_EVENT, listener);
    try {
      const preferences = { analytics: true, advertising: false };
      const state = consentStateFromPreferences(preferences);
      saveConsent(state, preferences);
      window.dispatchEvent(new StorageEvent('storage', { key: 'mythoria:consent-change' }));
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].detail).toMatchObject({ state, preferences });
    } finally {
      stop();
      window.removeEventListener(CONSENT_UPDATED_EVENT, listener);
    }
  });
});
