import { trackEvent } from '@/lib/analytics';
import type { GA4EventName } from '@/lib/analytics/events';

export function trackTrustpilot(
  event: Extract<GA4EventName, `trustpilot_${string}`>,
  placement: 'hero' | 'pricing' | 'community' | 'footer',
  locale: string,
) {
  return trackEvent(event, { placement, locale });
}
