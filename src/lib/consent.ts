import { getBrowserMeasurementId } from './analytics/destinations';
import {
  ANALYTICS_WITHDRAWAL_CHANGED_EVENT,
  isAnalyticsWithdrawalStorageKey,
  retryAnalyticsWithdrawal,
  revokeAnalyticsAttributionReceipt,
} from './analytics/receipt-client';

/**
 * Google Consent Mode v2 utilities
 *
 * This module manages user consent preferences for cookies and tracking.
 * Consent choices persist for 12 months as required by GDPR/ePrivacy.
 */

// Consent types matching Google Consent Mode v2
export type ConsentStatus = 'granted' | 'denied';

export interface ConsentState {
  ad_storage: ConsentStatus;
  ad_user_data: ConsentStatus;
  ad_personalization: ConsentStatus;
  analytics_storage: ConsentStatus;
}

export interface StoredConsent {
  version?: number;
  state: ConsentState;
  timestamp: number;
  preferences?: ConsentPreferences;
}

export interface ConsentPreferences {
  analytics: boolean;
  advertising: boolean;
  referrals?: boolean;
  trustpilot?: boolean;
}

export interface VersionedStoredConsent extends StoredConsent {
  version: 3;
  preferences: ConsentPreferences;
}

export interface ConsentUpdatedDetail {
  state: ConsentState;
  preferences: ConsentPreferences;
}

// Cookie configuration
export const CONSENT_COOKIE_NAME = 'mythoria_consent';
export const CONSENT_EXPIRY_DAYS = 365; // 12 months
export const CONSENT_UPDATED_EVENT = 'mythoria:consent-updated';
export const TRUSTPILOT_CONSENT_UPDATED_EVENT = 'mythoria:trustpilot-consent-updated';
export const CONSENT_PREFERENCES_REQUESTED_EVENT = 'mythoria:consent-preferences-requested';
export const CONSENT_COOKIE_VERSION = 3;

/**
 * Get default consent state (denied for all non-essential cookies)
 */
export function getDefaultConsent(): ConsentState {
  return {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: 'denied',
  };
}

/**
 * Get granted consent state (all cookies accepted)
 */
export function getGrantedConsent(): ConsentState {
  return {
    ad_storage: 'granted',
    ad_user_data: 'granted',
    ad_personalization: 'granted',
    analytics_storage: 'granted',
  };
}

export function consentStateFromPreferences(preferences: ConsentPreferences): ConsentState {
  return {
    analytics_storage: preferences.analytics ? 'granted' : 'denied',
    ad_storage: preferences.advertising ? 'granted' : 'denied',
    ad_user_data: preferences.advertising ? 'granted' : 'denied',
    ad_personalization: preferences.advertising ? 'granted' : 'denied',
  };
}

export function consentPreferencesFromState(state: ConsentState): ConsentPreferences {
  return {
    analytics: state.analytics_storage === 'granted',
    advertising:
      state.ad_storage === 'granted' &&
      state.ad_user_data === 'granted' &&
      state.ad_personalization === 'granted',
  };
}

/**
 * Check if consent has been given (either accept or reject)
 */
export function hasConsentChoice(): boolean {
  return getStoredConsent() !== null;
}

function isConsentState(value: unknown): value is ConsentState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Record<string, unknown>;
  return ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage'].every(
    (key) => state[key] === 'granted' || state[key] === 'denied',
  );
}

/**
 * Get stored consent from cookie
 */
export function getStoredConsent(): StoredConsent | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    const cookies = document.cookie.split(';');
    const consentCookie = cookies.find((c) => c.trim().startsWith(`${CONSENT_COOKIE_NAME}=`));

    if (!consentCookie) {
      return null;
    }

    const value = consentCookie.split('=')[1];
    const decoded = decodeURIComponent(value);
    const parsed = JSON.parse(decoded) as Partial<StoredConsent>;
    if (
      !isConsentState(parsed.state) ||
      typeof parsed.timestamp !== 'number' ||
      !Number.isSafeInteger(parsed.timestamp) ||
      parsed.timestamp <= 0
    )
      return null;
    const preferences = consentPreferencesFromState(parsed.state);
    if (parsed.version === CONSENT_COOKIE_VERSION) {
      preferences.referrals = parsed.preferences?.referrals === true;
      preferences.trustpilot = parsed.preferences?.trustpilot === true;
    }
    return parsed.version === CONSENT_COOKIE_VERSION
      ? {
          version: CONSENT_COOKIE_VERSION,
          state: parsed.state,
          timestamp: parsed.timestamp,
          preferences,
        }
      : { state: parsed.state, timestamp: parsed.timestamp, preferences };
  } catch {
    return null;
  }
}

/**
 * Save consent to the cookie. Return true when the caller should update Google Consent Mode.
 */
export function saveConsent(
  state: ConsentState,
  preferences = consentPreferencesFromState(state),
): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  const previous = getStoredConsent();
  const sameExistingPreferences =
    previous?.version === CONSENT_COOKIE_VERSION &&
    previous.preferences?.analytics === preferences.analytics &&
    previous.preferences.advertising === preferences.advertising &&
    (previous.preferences.referrals === true) === (preferences.referrals === true);
  if (
    sameExistingPreferences &&
    (previous.preferences?.trustpilot === true) === (preferences.trustpilot === true)
  )
    return false;
  const revokeReferral =
    previous?.preferences?.referrals === true && preferences.referrals !== true;
  const revokeAnalytics = previous?.state.analytics_storage === 'granted' && !preferences.analytics;
  const revokeAdvertising =
    previous?.preferences?.analytics === true &&
    previous.preferences.advertising &&
    !preferences.advertising;
  const stored: VersionedStoredConsent = {
    version: CONSENT_COOKIE_VERSION,
    state,
    // Keep the existing analytics grant and cookie expiry when only Trustpilot changes.
    timestamp: sameExistingPreferences
      ? previous.timestamp
      : Math.max(Date.now(), (previous?.timestamp ?? 0) + 1, lastChoice + 1),
    preferences,
  };

  const expires = new Date(stored.timestamp);
  expires.setDate(expires.getDate() + CONSENT_EXPIRY_DAYS);

  const cookieValue = encodeURIComponent(JSON.stringify(stored));

  // Set cookie with SameSite=Lax for security, Secure for HTTPS
  document.cookie = `${CONSENT_COOKIE_NAME}=${cookieValue}; expires=${expires.toUTCString()}; path=/; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
  lastChoice = Math.max(lastChoice, stored.timestamp);
  if (previous && (revokeAnalytics || revokeAdvertising) && typeof fetch === 'function')
    void revokeAnalyticsAttributionReceipt(
      revokeAnalytics ? 'analytics' : 'advertising',
      stored.timestamp,
    );
  notifyOtherTabs();
  if (revokeReferral && typeof fetch === 'function')
    void fetch('/api/referrals/clear', { method: 'POST' }).catch(() => undefined);
  if (sameExistingPreferences) window.dispatchEvent(new Event(TRUSTPILOT_CONSENT_UPDATED_EVENT));
  return !sameExistingPreferences;
}

/**
 * Clear consent cookie (for testing or reset purposes)
 */
export function clearConsent(): void {
  if (typeof window === 'undefined') {
    return;
  }

  lastChoice = Math.max(lastChoice, getStoredConsent()?.timestamp ?? 0);
  document.cookie = `${CONSENT_COOKIE_NAME}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  notifyOtherTabs();
}

let lastChoice = 0;
const signal = 'mythoria:consent-change';

function notifyOtherTabs() {
  try {
    // No consent values or identifiers in storage. The cookie is authoritative.
    window.localStorage.setItem(signal, '1');
    window.localStorage.removeItem(signal);
  } catch {
    // Storage may be disabled. Resume and dispatch guards still apply.
  }
}

export function observeConsentChanges() {
  let observed = getStoredConsent();
  const remember = () => {
    observed = getStoredConsent();
  };
  const reconcile = () => {
    retryAnalyticsWithdrawal();
    const stored = getStoredConsent();
    const changedChoice = stored?.timestamp !== observed?.timestamp;
    const changedTrustpilot = stored?.preferences?.trustpilot !== observed?.preferences?.trustpilot;
    observed = stored;
    if (changedChoice) updateGoogleConsent(stored?.state ?? getDefaultConsent());
    else if (changedTrustpilot) window.dispatchEvent(new Event(TRUSTPILOT_CONSENT_UPDATED_EVENT));
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === signal) reconcile();
    if (isAnalyticsWithdrawalStorageKey(event.key)) {
      window.dispatchEvent(new Event(ANALYTICS_WITHDRAWAL_CHANGED_EVENT));
      retryAnalyticsWithdrawal();
    }
  };
  retryAnalyticsWithdrawal();
  window.addEventListener(CONSENT_UPDATED_EVENT, remember);
  window.addEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, remember);
  window.addEventListener('storage', onStorage);
  window.addEventListener('focus', reconcile);
  window.addEventListener('pageshow', reconcile);
  window.addEventListener('online', reconcile);
  document.addEventListener('visibilitychange', reconcile);
  return () => {
    window.removeEventListener(CONSENT_UPDATED_EVENT, remember);
    window.removeEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, remember);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('focus', reconcile);
    window.removeEventListener('pageshow', reconcile);
    window.removeEventListener('online', reconcile);
    document.removeEventListener('visibilitychange', reconcile);
  };
}

/**
 * Update Google Consent Mode with the given state
 */
export function updateGoogleConsent(state: ConsentState): void {
  if (typeof window === 'undefined') {
    return;
  }

  const dispatchUpdate = () =>
    window.dispatchEvent(
      new CustomEvent<ConsentUpdatedDetail>(CONSENT_UPDATED_EVENT, {
        detail: {
          state,
          preferences: getStoredConsent()?.preferences || consentPreferencesFromState(state),
        },
      }),
    );

  const measurementId = getBrowserMeasurementId(window.location.origin);
  if (measurementId && state.analytics_storage === 'denied') {
    (window as unknown as Record<string, unknown>)[`ga-disable-${measurementId}`] = true;
  }
  // The isolated frame is torn down on withdrawal. No consent ping is sent.
  dispatchUpdate();
}
