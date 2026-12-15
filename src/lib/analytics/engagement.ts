import { CONSENT_UPDATED_EVENT, getStoredConsent } from '@/lib/consent';
import { analyticsPrivacyPaused } from './destinations';

let active: { grant: number; since: number } | undefined;

// Only account for the current continuously visible interval. A hidden tab,
// a grant change, or a full navigation starts a new interval. Never persist it.
export function startEngagementInterval() {
  const consent = getStoredConsent();
  active =
    consent?.state.analytics_storage === 'granted' &&
    document.visibilityState === 'visible' &&
    !analyticsPrivacyPaused()
      ? { grant: consent.timestamp, since: performance.now() }
      : undefined;
}

export function observeEngagement() {
  startEngagementInterval();
  document.addEventListener('visibilitychange', startEngagementInterval);
  window.addEventListener(CONSENT_UPDATED_EVENT, startEngagementInterval);
  window.addEventListener('pageshow', startEngagementInterval);
  return () => {
    document.removeEventListener('visibilitychange', startEngagementInterval);
    window.removeEventListener(CONSENT_UPDATED_EVENT, startEngagementInterval);
    window.removeEventListener('pageshow', startEngagementInterval);
    active = undefined;
  };
}

export function takeEngagement(grant: number) {
  const previous = active;
  startEngagementInterval();
  if (!previous || !active || active.grant !== grant || previous.grant !== grant) return;
  const elapsed = active.since - previous.since;
  if (elapsed > 0 && elapsed < 1800000) return Math.ceil(elapsed);
}
