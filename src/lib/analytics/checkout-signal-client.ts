import { getStoredConsent } from '@/lib/consent';
import { analyticsPrivacyPaused } from './destinations';
import { takeEngagement } from './engagement';
import { hasPendingAnalyticsWithdrawal } from './receipt-client';
import type { CheckoutSignal } from './checkout-signals';

export function observeCheckout(signal: CheckoutSignal) {
  try {
    const consent = getStoredConsent();
    if (
      consent?.state.analytics_storage !== 'granted' ||
      analyticsPrivacyPaused() ||
      hasPendingAnalyticsWithdrawal()
    )
      return;
    const grant = consent.timestamp;
    const engagement = takeEngagement(grant);
    if (!engagement) return;
    void fetch('/api/analytics/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      referrerPolicy: 'no-referrer',
      keepalive: true,
      body: JSON.stringify({ signal, grant, engagement }),
    }).catch(() => undefined);
  } catch {
    // Measurement is optional. Do not block prices, payment or recovery.
  }
}
