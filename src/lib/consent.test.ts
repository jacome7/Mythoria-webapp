import {
  CONSENT_UPDATED_EVENT,
  TRUSTPILOT_CONSENT_UPDATED_EVENT,
  clearConsent,
  consentStateFromPreferences,
  getDefaultConsent,
  getGrantedConsent,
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

  it.each([
    { version: 3, preferences: { analytics: true, advertising: true, referrals: true } },
    { preferences: { trustpilot: true } },
    { version: 3, preferences: { trustpilot: 'true' } },
  ])('requires an explicit boolean Trustpilot choice in the current cookie', (cookie) => {
    document.cookie = `mythoria_consent=${encodeURIComponent(
      JSON.stringify({ ...cookie, state: getGrantedConsent(), timestamp: Date.now() }),
    )}; path=/`;

    expect(getStoredConsent()?.preferences?.analytics).toBe(true);
    expect(getStoredConsent()?.preferences?.trustpilot).not.toBe(true);
  });

  it('updates and revokes Trustpilot consent without changing the existing analytics grant', () => {
    const preferences = { analytics: true, advertising: true, referrals: true };
    const state = consentStateFromPreferences(preferences);
    saveConsent(state, preferences);
    const original = getStoredConsent();
    const listener = jest.fn();
    window.addEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, listener);
    try {
      expect(saveConsent(state, { ...preferences, trustpilot: true })).toBe(false);
      expect(getStoredConsent()).toEqual({
        ...original,
        preferences: { ...preferences, trustpilot: true },
      });
      expect(saveConsent(state, { ...preferences, trustpilot: false })).toBe(false);
      expect(getStoredConsent()).toEqual(original);
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, listener);
    }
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

  it('reconciles Trustpilot-only changes from a different tab without an analytics update', () => {
    saveConsent(getGrantedConsent(), { analytics: true, advertising: true, trustpilot: true });
    const stored = getStoredConsent();
    const analyticsListener = jest.fn();
    const trustpilotListener = jest.fn();
    const stop = observeConsentChanges();
    window.addEventListener(CONSENT_UPDATED_EVENT, analyticsListener);
    window.addEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, trustpilotListener);
    try {
      document.cookie = `mythoria_consent=${encodeURIComponent(
        JSON.stringify({ ...stored, preferences: { ...stored?.preferences, trustpilot: false } }),
      )}; path=/`;
      window.dispatchEvent(new StorageEvent('storage', { key: 'mythoria:consent-change' }));

      expect(getStoredConsent()?.preferences?.trustpilot).toBe(false);
      expect(trustpilotListener).toHaveBeenCalledTimes(1);
      expect(analyticsListener).not.toHaveBeenCalled();
    } finally {
      stop();
      window.removeEventListener(CONSENT_UPDATED_EVENT, analyticsListener);
      window.removeEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, trustpilotListener);
    }
  });
});
