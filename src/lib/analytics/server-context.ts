import { safeAcquisition } from './acquisition';
import { readConsentEvidence, readAnalyticsConsentCookie } from './consent-server';
import { and, eq, gt, isNull, lte, or } from 'drizzle-orm';
import { db } from '@/db';
import { analyticsAttributions } from '@/db/schema';
import { getValidatedIntent } from '@/lib/campaign-context';
import {
  sanitizeClientAnalyticsContext,
  type ClientAnalyticsContext,
} from '@/lib/analytics/ecommerce';
import type { AnalyticsConsent } from '@/db/schema';
import { ANALYTICS_BASE_URL, sanitizeAnalyticsPageUrl } from './page-context';

interface ResolveServerAnalyticsContextInput {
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

  const evidence = readConsentEvidence(storedConsentValue);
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
      return { consent };
    }
  }

  if (
    attribution &&
    (attribution.advertisingRevokedAt || attribution.consent?.adUserData !== 'granted')
  ) {
    consent.adUserData = 'denied';
    consent.adPersonalization = 'denied';
  }
  const storedContext = attribution ? contextFromAttribution(attribution) : undefined;
  if (
    requireMatchingSession &&
    (!incoming?.sessionId ||
      !attribution ||
      !evidence ||
      evidence.consentChoiceAt > occurredAt ||
      attribution.consentVersion !== evidence.consentVersion ||
      attribution.consentChoiceAt?.getTime() !== evidence.consentChoiceAt.getTime() ||
      attribution.authorId !== authorId ||
      incoming.sessionId * 1000 > occurredAt.getTime() ||
      incoming.clientId !== attribution.clientId ||
      incoming.sessionId !== attribution.sessionId)
  ) {
    // Keep consent for operational accounting, never guess a purchase session.
    return { consent };
  }
  const matchingIncoming =
    incoming &&
    attribution &&
    incoming.clientId === attribution.clientId &&
    (!incoming.sessionId || !attribution.sessionId || incoming.sessionId === attribution.sessionId)
      ? incoming
      : undefined;
  if (
    attribution &&
    incoming &&
    (incoming.clientId !== attribution.clientId ||
      (incoming.sessionId && attribution.sessionId && incoming.sessionId !== attribution.sessionId))
  ) {
    console.warn('[Analytics] Incoming GA identity did not match explicit attribution');
  }
  const candidateContext = storedContext
    ? {
        ...storedContext,
        ...(matchingIncoming?.pageLocation ? { pageLocation: matchingIncoming.pageLocation } : {}),
        ...(matchingIncoming?.pageReferrer ? { pageReferrer: matchingIncoming.pageReferrer } : {}),
        ...(matchingIncoming?.engagementTimeMsec
          ? { engagementTimeMsec: matchingIncoming.engagementTimeMsec }
          : {}),
      }
    : incoming;
  const context = candidateContext ? { ...candidateContext, consent } : undefined;
  const primaryIntent = storedContext ? storedContext.primaryIntent : incoming?.primaryIntent;
  const landingSlug = attribution?.landingSlug || undefined;
  const landingPath = attribution?.firstLandingPath || undefined;
  return {
    consent,
    ...(evidence && attribution
      ? {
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
        }
      : {}),
    ...(context ? { context: { ...context, ...(primaryIntent ? { primaryIntent } : {}) } } : {}),
    ...(attribution ? { attributionId: attribution.attributionId } : {}),
    ...(primaryIntent ? { primaryIntent } : {}),
    ...(landingSlug ? { landingSlug } : {}),
    ...(landingPath ? { landingPath } : {}),
  };
}
