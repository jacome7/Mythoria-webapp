import type { AnalyticsConsent } from '@/db/schema';

export function readAnalyticsConsentCookie(value?: string): AnalyticsConsent | undefined {
  if (!value) return undefined;
  try {
    const stored = JSON.parse(decodeURIComponent(value)) as {
      state?: { analytics_storage?: unknown; ad_user_data?: unknown; ad_personalization?: unknown };
    };
    if (stored.state?.analytics_storage !== 'granted') return undefined;
    return {
      analyticsStorage: 'granted',
      adUserData: stored.state.ad_user_data === 'granted' ? 'granted' : 'denied',
      adPersonalization: stored.state.ad_personalization === 'granted' ? 'granted' : 'denied',
    };
  } catch {
    return undefined;
  }
}

export function readConsentEvidence(value?: string) {
  if (!value || !readAnalyticsConsentCookie(value)) return;
  try {
    const { timestamp, version } = JSON.parse(decodeURIComponent(value));
    if (
      version !== 3 ||
      !Number.isSafeInteger(timestamp) ||
      timestamp <= 0 ||
      timestamp > Date.now() ||
      Date.now() - timestamp > 365 * 86400000
    )
      return;
    return { consentVersion: 3, consentChoiceAt: new Date(timestamp) };
  } catch {
    return;
  }
}

// Never accept a future choice early or clamp it to a different timestamp
// on every request. Give the same capture one chance to cross the boundary.
export function grantRetryDelay(value?: string) {
  if (!value) return;
  try {
    const { version, timestamp } = JSON.parse(decodeURIComponent(value));
    if (version !== 3 || !Number.isSafeInteger(timestamp)) return;
    const ahead = timestamp - Date.now();
    if (ahead > 0 && ahead <= 1500) return ahead + 25;
  } catch {
    return;
  }
}
