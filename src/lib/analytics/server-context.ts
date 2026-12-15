import { isGaClientId } from './destinations';
import { safeAcquisition } from './acquisition';
import { readConsentEvidence, readAnalyticsConsentCookie } from './consent-server';
import { and, eq, gt, isNull, lte, or } from 'drizzle-orm';
import { db } from '@/db';
import type { snapshotOrderAnalytics } from '@/db/services/payment';
import { analyticsAttributions, directOrders, paymentOrders } from '@/db/schema';
import { getValidatedIntent } from '@/lib/campaign-context';
import {
  sanitizeClientAnalyticsContext,
  type ClientAnalyticsContext,
} from '@/lib/analytics/ecommerce';
import type { AnalyticsConsent } from '@/db/schema';
import { ANALYTICS_BASE_URL, sanitizeAnalyticsPageUrl } from './page-context';

interface ResolveServerAnalyticsContextInput {
  directOrderId?: string;
  browserContext?: unknown;
  attributionId?: string;
  authorId: string;
  storedConsentValue?: string;
  occurredAt?: Date;
  requireMatchingSession?: boolean;
}

export interface ResolvedServerAnalyticsContext {
  consentVersion?: number;
  consentGrantedAt?: Date;
  firstCampaign?: ReturnType<typeof safeAcquisition>;
  latestCampaign?: ReturnType<typeof safeAcquisition>;
  context?: ClientAnalyticsContext;
  consent?: AnalyticsConsent;
  attributionId?: string;
  primaryIntent?: ClientAnalyticsContext['primaryIntent'];
  landingSlug?: string;
  landingPath?: string;
}

type AttributionRow = typeof analyticsAttributions.$inferSelect;

function contextFromAttribution(row: AttributionRow): ClientAnalyticsContext {
  const primaryIntent = getValidatedIntent(row.firstPrimaryIntent || row.primaryIntent);
  const pageLocation = row.latestPath
    ? sanitizeAnalyticsPageUrl(`${ANALYTICS_BASE_URL}${row.latestPath}`)
    : undefined;
  const pageReferrer = row.latestReferrerPath
    ? sanitizeAnalyticsPageUrl(`${ANALYTICS_BASE_URL}${row.latestReferrerPath}`)
    : undefined;
  return {
    clientId: row.clientId,
    ...(row.sessionId ? { sessionId: row.sessionId } : {}),
    ...(primaryIntent ? { primaryIntent } : {}),
    ...(pageLocation ? { pageLocation } : {}),
    ...(pageReferrer ? { pageReferrer } : {}),
    ...(row.engagementTimeMsec ? { engagementTimeMsec: row.engagementTimeMsec } : {}),
    consent: row.consent,
  };
}

/** Resolve consented GA4 identity consistently across server-side funnel endpoints. */
export async function resolveServerAnalyticsContext({
  directOrderId,
  browserContext,
  attributionId,
  authorId,
  storedConsentValue,
  occurredAt = new Date(),
  requireMatchingSession = false,
}: ResolveServerAnalyticsContextInput): Promise<ResolvedServerAnalyticsContext> {
  const incoming = sanitizeClientAnalyticsContext(browserContext);
  const consent = readAnalyticsConsentCookie(storedConsentValue);
  if (!consent) return {};
  let attribution: AttributionRow | undefined;

  const unavailable = (reason: string) => {
    console.info('[Analytics] action context unavailable', { reason });
    return { consent: { ...consent, actionGrantMs: null } };
  };
  const evidence = readConsentEvidence(storedConsentValue);
  if (!evidence || evidence.consentChoiceAt > occurredAt) return unavailable('grant_unverified');
  if (attributionId) {
    try {
      [attribution] = await db
        .select()
        .from(analyticsAttributions)
        .where(
          and(
            eq(analyticsAttributions.attributionId, attributionId),
            lte(analyticsAttributions.createdAt, occurredAt),
            gt(analyticsAttributions.expiresAt, occurredAt),
            isNull(analyticsAttributions.revokedAt),
            or(
              isNull(analyticsAttributions.latestAttributionAt),
              lte(analyticsAttributions.latestAttributionAt, occurredAt),
            ),
            or(
              isNull(analyticsAttributions.authorId),
              eq(analyticsAttributions.authorId, authorId),
            ),
          ),
        )
        .limit(1);
    } catch {
      return unavailable('receipt_lookup_failed');
    }
  }

  if (
    attribution &&
    (attribution.advertisingRevokedAt || attribution.consent?.adUserData !== 'granted')
  ) {
    consent.adUserData = 'denied';
    consent.adPersonalization = 'denied';
  }
  if (!attribution) return unavailable('receipt_unavailable');
  if (attribution.authorId !== authorId) return unavailable('owner_mismatch');
  if (
    attribution.consentVersion !== evidence.consentVersion ||
    attribution.consentChoiceAt?.getTime() !== evidence.consentChoiceAt.getTime() ||
    attribution.consent.analyticsStorage !== 'granted'
  )
    return unavailable('grant_mismatch');
  // Fulfilment can follow a hosted Stripe redirect. Never let the return
  // page or a recovery request substitute its own session for the paid order.
  if (directOrderId) {
    try {
      const [order] = await db
        .select({
          stripeCents: directOrders.stripeCents,
          metadata: paymentOrders.metadata,
          paymentStatus: paymentOrders.status,
        })
        .from(directOrders)
        .leftJoin(
          paymentOrders,
          and(
            eq(directOrders.paymentOrderId, paymentOrders.orderId),
            eq(paymentOrders.authorId, authorId),
          ),
        )
        .where(and(eq(directOrders.id, directOrderId), eq(directOrders.authorId, authorId)))
        .limit(1);
      if (!order) return unavailable('order_unavailable');
      if (order.stripeCents > 0) {
        const original = (
          order.metadata as { analytics?: ReturnType<typeof snapshotOrderAnalytics> } | null
        )?.analytics;
        if (
          !original ||
          order.paymentStatus !== 'completed' ||
          original.analytics_storage !== 'granted' ||
          original.attribution_id !== attribution.attributionId ||
          original.consent_version !== evidence.consentVersion ||
          original.consent_granted_at !== evidence.consentChoiceAt.toISOString() ||
          !isGaClientId(original.client_id) ||
          !Number.isSafeInteger(original.session_id) ||
          original.session_id <= 0 ||
          !(original.engagement_time_msec > 0) ||
          !(Date.parse(original.captured_at) <= occurredAt.getTime()) ||
          Date.parse(original.captured_at) <
            Math.max(original.session_id * 1000, evidence.consentChoiceAt.getTime())
        )
          return unavailable('order_identity_unavailable');
        consent.actionGrantMs = evidence.consentChoiceAt.getTime();
        if (original.ad_user_data !== 'granted') consent.adUserData = 'denied';
        if (original.ad_personalization !== 'granted') consent.adPersonalization = 'denied';
        const primaryIntent = getValidatedIntent(original.primary_intent) ?? undefined;
        return {
          consent,
          attributionId: original.attribution_id,
          consentVersion: original.consent_version,
          consentGrantedAt: evidence.consentChoiceAt,
          primaryIntent,
          firstCampaign: original.first_campaign,
          latestCampaign: original.latest_campaign,
          context: {
            clientId: original.client_id,
            sessionId: original.session_id,
            consent,
            engagementTimeMsec: original.engagement_time_msec,
            primaryIntent,
            pageLocation: original.page_location,
            pageReferrer: original.page_referrer,
          },
        };
      }
    } catch {
      return unavailable('order_lookup_failed');
    }
  }
  if (
    !isGaClientId(attribution.clientId) ||
    !attribution.sessionId ||
    attribution.sessionId * 1000 > occurredAt.getTime()
  )
    return unavailable('session_missing');
  // Private routes cannot start the browser tag. Only use this exact owner's
  // recent receipt there. Checkout always requires a fresh browser pair.
  if (
    !incoming &&
    (requireMatchingSession ||
      browserContext != null ||
      occurredAt.getTime() - attribution.sessionId * 1000 >= 30 * 60_000)
  )
    return unavailable('browser_session_missing');
  if (
    incoming &&
    (incoming.clientId !== attribution.clientId || incoming.sessionId !== attribution.sessionId)
  )
    return unavailable('identity_mismatch');
  const storedContext = contextFromAttribution(attribution);
  const matchingIncoming = incoming;
  if (!requireMatchingSession) consent.actionGrantMs = evidence.consentChoiceAt.getTime();
  const candidateContext = {
    ...storedContext,
    ...(matchingIncoming?.pageLocation ? { pageLocation: matchingIncoming.pageLocation } : {}),
    ...(matchingIncoming?.pageReferrer ? { pageReferrer: matchingIncoming.pageReferrer } : {}),
    ...(matchingIncoming?.engagementTimeMsec
      ? { engagementTimeMsec: matchingIncoming.engagementTimeMsec }
      : {}),
  };
  const context = { ...candidateContext, consent };
  const primaryIntent = storedContext.primaryIntent;
  const landingSlug = attribution?.landingSlug || undefined;
  const landingPath = attribution?.firstLandingPath || undefined;
  return {
    consent,

    consentVersion: evidence.consentVersion,
    consentGrantedAt: evidence.consentChoiceAt,
    firstCampaign: safeAcquisition({
      utm_source: attribution.firstUtmSource ?? undefined,
      utm_medium: attribution.firstUtmMedium ?? undefined,
      utm_campaign: attribution.firstUtmCampaign ?? undefined,
    }),
    latestCampaign: safeAcquisition({
      utm_source: attribution.utmSource ?? undefined,
      utm_medium: attribution.utmMedium ?? undefined,
      utm_campaign: attribution.utmCampaign ?? undefined,
    }),
    context,
    attributionId: attribution.attributionId,
    ...(primaryIntent ? { primaryIntent } : {}),
    ...(landingSlug ? { landingSlug } : {}),
    ...(landingPath ? { landingPath } : {}),
  };
}
