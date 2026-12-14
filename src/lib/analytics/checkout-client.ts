'use client';

import { getGoogleAnalyticsContext } from '@/lib/analytics';
import { getStoredConsent } from '@/lib/consent';
import { captureAnalyticsAttribution } from './receipt-client';

// Refresh the HttpOnly receipt for this consent grant only. Checkout must still work
// when measurement is paused, blocked or slow.
export async function getCheckoutAnalytics() {
  const unavailable = { analyticsContext: undefined, currentGrant: () => false };
  try {
    const grant = getStoredConsent();
    if (grant?.state.analytics_storage !== 'granted') return unavailable;
    const currentGrant = () => {
      const current = getStoredConsent();
      return (
        current?.state.analytics_storage === 'granted' && current.timestamp === grant.timestamp
      );
    };
    const context = await getGoogleAnalyticsContext({ forceRefresh: true, timeoutMs: 750 });
    if (!context?.sessionId || !currentGrant()) return unavailable;
    const linked = await Promise.race([
      captureAnalyticsAttribution({ analyticsContext: context }),
      new Promise<false>((resolve) => window.setTimeout(() => resolve(false), 750)),
    ]);
    return linked && currentGrant() ? { analyticsContext: context, currentGrant } : unavailable;
  } catch {
    return unavailable;
  }
}
