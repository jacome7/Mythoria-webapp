import { createHash, randomUUID } from 'node:crypto';
import { auth } from '@clerk/nextjs/server';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { createLogger, format, transports } from 'winston';
import { db } from '@/db';
import { analyticsAttributions, authors } from '@/db/schema';
import { STORY_INTENTS } from '@/constants/intents';
import {
  type ClientAnalyticsContext,
  sanitizeClientAnalyticsContext,
} from '@/lib/analytics/ecommerce';
import { sanitizeAnalyticsPathname } from '@/lib/analytics/page-context';
import {
  grantRetryDelay,
  readAnalyticsConsentCookie,
  readConsentEvidence,
} from '@/lib/analytics/consent-server';
import { analyticsPrivacyPaused, isGaClientId } from '@/lib/analytics/destinations';
import { getLandingPageBySlug } from '@/content/landing-pages';
import type { CampaignParams } from '@/lib/campaign-context';
import { safeAcquisition } from '@/lib/analytics/acquisition';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';
import {
  OBREF_COOKIE_NAME,
  OPPREF_COOKIE_NAME,
  readAdvertisingConsent,
} from '@/lib/openai-ads/context';
import { AD_CONTEXT_LIMITS } from '@/lib/openai-ads/types';

export const runtime = 'nodejs';

const attributionLogger = createLogger({
  defaultMeta: { service: 'mythoria-webapp', component: 'analytics-attribution' },
  format: format.combine(format.timestamp(), format.json()),
  transports: [new transports.Console()],
});

const STORY_SHARE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const optionalValue = z.string().trim().max(255).optional();
const opprefValue = z.string().trim().max(AD_CONTEXT_LIMITS.oppref).optional();
const landingSlugValue = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\\/?#\u0000-\u001f\u007f]+$/)
  .optional();
const attributionSchema = z.object({
  analyticsContext: z.unknown().optional(),
  landingPath: z.string().trim().max(160).optional(),
  latestPath: z.string().trim().max(160).optional(),
  landingSlug: z.string().trim().max(160).optional(),
  primaryIntent: z.enum(STORY_INTENTS).optional(),
  // OpenAI Ads click reference. Persisted only with advertising consent; never a GA4 parameter.
  oppref: opprefValue,
  campaign: z
    .object({
      utm_source: optionalValue,
      utm_medium: optionalValue,
      utm_campaign: optionalValue,
      utm_id: optionalValue,
      utm_term: optionalValue,
      utm_content: optionalValue,
      gclid: optionalValue,
      gbraid: optionalValue,
      wbraid: optionalValue,
      oppref: opprefValue,
    })
    .optional(),
});

function cookieReference(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // Keep the raw cookie value.
  }
  const trimmed = decoded.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
}

/**
 * OpenAI Ads references to persist: identifiers only with advertising consent, explicit nulls to
 * clear previously stored ones once advertising is no longer granted.
 */
function openAiReferenceFields(
  request: NextRequest,
  advertisingGranted: boolean,
  oppref: string | undefined,
  now: Date,
) {
  if (!advertisingGranted) return { oppref: null, opprefCapturedAt: null, obref: null };
  const clickReference =
    oppref ||
    cookieReference(request.cookies.get(OPPREF_COOKIE_NAME)?.value, AD_CONTEXT_LIMITS.oppref);
  const browserReference = cookieReference(
    request.cookies.get(OBREF_COOKIE_NAME)?.value,
    AD_CONTEXT_LIMITS.obref,
  );
  return {
    ...(clickReference ? { oppref: clickReference, opprefCapturedAt: now } : {}),
    ...(browserReference ? { obref: browserReference } : {}),
  };
}

function cleanAdReference(value?: string): string | undefined {
  return value && /^[A-Za-z0-9_.~-]+$/.test(value) ? value : undefined;
}

function sanitizeCampaignAttribution(campaign: CampaignParams): CampaignParams {
  const acquisition = safeAcquisition(campaign);
  if (!acquisition) return {};
  return {
    utm_source: acquisition.campaign_source,
    utm_medium: acquisition.campaign_medium,
    utm_campaign: acquisition.campaign_name,
  };
}

// Use the existing primary key as an atomic retry fence. Never accept a raw
// receipt ID from the request body or derive one from an account or timestamp alone.
function retryId(key: string, grant: Date) {
  const hex = createHash('sha256')
    .update('receipt-v1:' + key + ':' + grant.getTime())
    .digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    'a' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}

export async function POST(request: NextRequest) {
  return capture(request, { requestId: randomUUID(), started: performance.now() });
}

function sqlState(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  // Drizzle wraps the driver error in a cause. Its message includes query parameters.
  const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } };
  return [cause?.code, code].find(
    (value): value is string => typeof value === 'string' && /^[0-9A-Z]{5}$/.test(value),
  );
}

function transientLookup(error: unknown) {
  const state = sqlState(error);
  if (state) return /^(08...|40001|40P01|55P03|57P0[123]|53300)$/.test(state);
  const driver = (error as { cause?: unknown })?.cause ?? error;
  return (
    driver instanceof Error &&
    (['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED'].includes(
      (driver as NodeJS.ErrnoException).code ?? '',
    ) ||
      /timeout exceeded when trying to connect|connection terminated due to connection timeout/i.test(
        driver.message,
      ))
  );
}

async function capture(
  request: NextRequest,
  diagnostics: { requestId: string; started: number },
  retryBody?: z.infer<typeof attributionSchema>,
): Promise<NextResponse> {
  let stage = 'consent';
  let lookupStarted = 0;
  let lookupRetried = false;
  try {
    if (analyticsPrivacyPaused()) return NextResponse.json({ captured: false }, { status: 202 });
    const cookie = request.cookies.get(CONSENT_COOKIE_NAME)?.value;
    const consent = readAnalyticsConsentCookie(cookie);
    if (!consent) return NextResponse.json({ captured: false }, { status: 202 });
    const consentEvidence = readConsentEvidence(cookie);
    const advertisingGranted = readAdvertisingConsent(cookie) === 'granted';

    // Do not create an unversioned receipt while the device clock is ahead.
    // The coordinator retries with the same choice once server time catches up.
    if (!consentEvidence)
      return NextResponse.json(
        { captured: false, reason: 'grant_unverified', retryAfterMs: grantRetryDelay(cookie) },
        { status: 202 },
      );
    stage = 'request_body';
    const key = z.string().uuid().safeParse(request.headers.get('x-receipt-retry'));
    const candidate = key.success ? retryId(key.data, consentEvidence.consentChoiceAt) : undefined;
    const body = retryBody ?? attributionSchema.parse(await request.json().catch(() => undefined));
    const incoming = sanitizeClientAnalyticsContext(body.analyticsContext);
    const now = new Date();
    const validExistingId = z
      .string()
      .uuid()
      .safeParse(request.cookies.get('mythoria_attribution')?.value);
    const lookupId = !retryBody && validExistingId.success ? validExistingId.data : candidate;
    stage = 'receipt_lookup';
    const lookup = async (id: string) =>
      db
        .select()
        .from(analyticsAttributions)
        .where(and(eq(analyticsAttributions.attributionId, id)))
        .limit(1);
    lookupStarted = performance.now();
    const [priorRow] = lookupId
      ? await lookup(lookupId).catch(async (error) => {
          if (
            !transientLookup(error) ||
            request.signal.aborted ||
            performance.now() - lookupStarted > 1500
          )
            throw error;
          lookupRetried = true;
          await new Promise((resolve) => setTimeout(resolve, 75));
          if (request.signal.aborted) throw error;
          return lookup(lookupId);
        })
      : [];
    if (
      priorRow?.revokedAt &&
      (!consentEvidence || consentEvidence.consentChoiceAt <= priorRow.revokedAt)
    )
      return NextResponse.json({ captured: false }, { status: 202 });
    const currentRow =
      priorRow?.revokedAt || (priorRow?.expiresAt && priorRow.expiresAt <= now)
        ? undefined
        : priorRow;
    if (
      currentRow?.consentChoiceAt &&
      (!consentEvidence || currentRow.consentChoiceAt > consentEvidence.consentChoiceAt)
    )
      return NextResponse.json({ captured: false }, { status: 202 });
    if (
      advertisingGranted &&
      currentRow?.advertisingRevokedAt &&
      (!consentEvidence || consentEvidence.consentChoiceAt <= currentRow.advertisingRevokedAt)
    )
      return NextResponse.json({ captured: false }, { status: 202 });
    const changedGrant =
      currentRow &&
      consentEvidence &&
      (currentRow.consentChoiceAt?.getTime() !== consentEvidence.consentChoiceAt.getTime() ||
        currentRow.consentVersion !== consentEvidence.consentVersion);
    stage = 'authentication';
    const userId =
      currentRow && !changedGrant && !currentRow.authorId ? undefined : (await auth()).userId;
    stage = 'author_lookup';
    const [author] = userId
      ? await db
          .select({ authorId: authors.authorId })
          .from(authors)
          .where(eq(authors.clerkUserId, userId))
          .limit(1)
      : [];

    stage = 'receipt_context';
    // A shared browser may have switched accounts since the last capture.
    // Never update another account's receipt or inherit its campaign.
    const differentOwner = currentRow?.authorId && currentRow.authorId !== author?.authorId;
    const existingRow = changedGrant || differentOwner ? undefined : currentRow;
    if (retryBody && !existingRow) return NextResponse.json({ captured: false }, { status: 202 });
    const complete =
      incoming &&
      isGaClientId(incoming.clientId) &&
      incoming.sessionId &&
      incoming.sessionId * 1000 <= now.getTime()
        ? incoming
        : undefined;
    const analytics: ClientAnalyticsContext = {
      ...(complete ?? {}),
      clientId: complete ? complete.clientId : existingRow?.clientId || `fp.${randomUUID()}`,
      consent,
    };
    const sessionId =
      analytics.sessionId ??
      (existingRow?.clientId === analytics.clientId
        ? (existingRow.sessionId ?? undefined)
        : undefined);

    const {
      oppref: campaignOppref,
      gclid,
      gbraid,
      wbraid,
      ...campaignParams
    } = body.campaign || {};
    const shareTouch = campaignParams.utm_campaign === 'story_share';
    const campaign: CampaignParams = {
      ...(shareTouch ? {} : sanitizeCampaignAttribution(campaignParams)),
      ...(advertisingGranted && !shareTouch
        ? {
            gclid: cleanAdReference(gclid),
            gbraid: cleanAdReference(gbraid),
            wbraid: cleanAdReference(wbraid),
          }
        : {}),
    };
    const openAiFields =
      shareTouch && advertisingGranted
        ? {}
        : openAiReferenceFields(
            request,
            advertisingGranted,
            cleanAdReference(body.oppref || campaignOppref),
            now,
          );
    const expiresAt = new Date(now.getTime() + STORY_SHARE_MAX_AGE_SECONDS * 1_000);
    const pageFromContext = analytics.pageLocation
      ? sanitizeAnalyticsPathname(new URL(analytics.pageLocation).pathname)
      : undefined;
    const legacyLandingPath = body.landingSlug?.startsWith('/') ? body.landingSlug : undefined;
    const parsedLandingSlug = landingSlugValue.safeParse(
      body.landingSlug?.startsWith('/') ? undefined : body.landingSlug,
    );
    const landingSlug =
      parsedLandingSlug.success &&
      parsedLandingSlug.data &&
      getLandingPageBySlug(parsedLandingSlug.data)
        ? parsedLandingSlug.data
        : undefined;
    const rawLandingPath = body.landingPath || legacyLandingPath;
    const landingPath = sanitizeAnalyticsPathname(rawLandingPath || '') || pageFromContext;
    const latestPath =
      sanitizeAnalyticsPathname(body.latestPath || '') || pageFromContext || landingPath;
    const referrerPath = analytics.pageReferrer
      ? sanitizeAnalyticsPathname(new URL(analytics.pageReferrer).pathname)
      : undefined;
    const clickIdentifier = campaign.gclid || campaign.gbraid || campaign.wbraid;
    const clickIdentifierKind = campaign.gclid
      ? 'gclid'
      : campaign.gbraid
        ? 'gbraid'
        : campaign.wbraid
          ? 'wbraid'
          : undefined;
    const insertValues = {
      clientId: analytics.clientId,
      sessionId,
      engagementTimeMsec: analytics.engagementTimeMsec,
      consent: analytics.consent,
      ...consentEvidence,
      landingSlug,
      primaryIntent: body.primaryIntent,
      utmSource: campaign.utm_source,
      utmMedium: campaign.utm_medium,
      utmCampaign: campaign.utm_campaign,
      utmId: campaign.utm_id,
      utmTerm: campaign.utm_term,
      utmContent: campaign.utm_content,
      gclid: campaign.gclid,
      gbraid: campaign.gbraid,
      wbraid: campaign.wbraid,
      firstLandingPath: landingPath,
      firstPrimaryIntent: body.primaryIntent,
      firstUtmSource: campaign.utm_source,
      firstUtmMedium: campaign.utm_medium,
      firstUtmCampaign: campaign.utm_campaign,
      firstUtmId: campaign.utm_id,
      firstUtmTerm: campaign.utm_term,
      firstUtmContent: campaign.utm_content,
      firstClickIdentifier: clickIdentifier,
      firstClickIdentifierKind: clickIdentifierKind,
      latestPath,
      latestReferrerPath: referrerPath,
      latestAttributionAt: now,
      expiresAt,
      ...(advertisingGranted ? openAiFields : {}),
    };
    // Compare the row at UPDATE time, not the earlier SELECT snapshot: parallel
    // captures must not retain an old boundary after a real acquisition change.
    // A refresh without acquisition fields retains the previous touch. A
    // new source with no approved label cannot inherit the prior campaign.
    const latestCampaign = campaign.utm_source ? (campaign.utm_campaign ?? null) : undefined;
    const temporalContext = {
      clientId: analytics.clientId,
      sessionId: sessionId ?? null,
      consent: analytics.consent,
      landingSlug,
      primaryIntent: body.primaryIntent,
      utmSource: campaign.utm_source,
      utmMedium: campaign.utm_medium,
      utmCampaign: latestCampaign,
      utmId: campaign.utm_id,
      utmTerm: campaign.utm_term,
      utmContent: campaign.utm_content,
      gclid: advertisingGranted ? campaign.gclid : null,
      gbraid: advertisingGranted ? campaign.gbraid : null,
      wbraid: advertisingGranted ? campaign.wbraid : null,
    };
    const unchangedContext = and(
      ...(Object.keys(temporalContext) as Array<keyof typeof temporalContext>).flatMap((key) => {
        const value = temporalContext[key];
        // Drizzle omits undefined SET values, retaining the existing column.
        if (value === undefined) return [];
        return [
          sql`${analyticsAttributions[key]} is not distinct from ${key === 'consent' ? JSON.stringify(value) : value}`,
        ];
      }),
    );
    stage = 'receipt_update';
    const [existing] = existingRow
      ? await db
          .update(analyticsAttributions)
          .set({
            clientId: analytics.clientId,
            sessionId: sessionId ?? null,
            engagementTimeMsec: analytics.engagementTimeMsec,
            consent: analytics.consent,
            ...(existingRow.consentChoiceAt ? {} : consentEvidence),
            landingSlug,
            primaryIntent: body.primaryIntent,
            utmSource: campaign.utm_source,
            utmMedium: campaign.utm_medium,
            utmCampaign: latestCampaign,
            utmId: campaign.utm_id,
            utmTerm: campaign.utm_term,
            utmContent: campaign.utm_content,
            gclid: advertisingGranted ? campaign.gclid : null,
            gbraid: advertisingGranted ? campaign.gbraid : null,
            wbraid: advertisingGranted ? campaign.wbraid : null,
            latestPath,
            latestReferrerPath: referrerPath,
            latestAttributionAt: sql`case when ${unchangedContext}
              then coalesce(${analyticsAttributions.latestAttributionAt}, ${analyticsAttributions.createdAt})
              else ${now.toISOString()}::timestamptz end`,
            expiresAt,
            ...openAiFields,
            firstLandingPath:
              existingRow.firstLandingPath || existingRow.landingSlug || landingPath,
            firstPrimaryIntent:
              existingRow.firstPrimaryIntent || existingRow.primaryIntent || body.primaryIntent,
            firstUtmSource:
              existingRow.firstUtmSource || existingRow.utmSource || campaign.utm_source,
            firstUtmMedium: existingRow.firstUtmSource
              ? existingRow.firstUtmMedium
              : existingRow.utmSource
                ? existingRow.utmMedium
                : campaign.utm_medium,
            firstUtmCampaign: existingRow.firstUtmSource
              ? existingRow.firstUtmCampaign
              : existingRow.utmSource
                ? existingRow.utmCampaign
                : campaign.utm_campaign,
            firstUtmId: existingRow.firstUtmId || existingRow.utmId || campaign.utm_id,
            firstUtmTerm: existingRow.firstUtmTerm || existingRow.utmTerm || campaign.utm_term,
            firstUtmContent:
              existingRow.firstUtmContent || existingRow.utmContent || campaign.utm_content,
            firstClickIdentifier: !advertisingGranted
              ? null
              : existingRow.firstClickIdentifier ||
                existingRow.gclid ||
                existingRow.gbraid ||
                existingRow.wbraid ||
                clickIdentifier,
            firstClickIdentifierKind: !advertisingGranted
              ? null
              : existingRow.firstClickIdentifierKind ||
                (existingRow.gclid
                  ? 'gclid'
                  : existingRow.gbraid
                    ? 'gbraid'
                    : existingRow.wbraid
                      ? 'wbraid'
                      : clickIdentifierKind),
          })
          .where(
            and(
              eq(analyticsAttributions.attributionId, existingRow.attributionId),
              // Compare and swap: stale pending writers must not erase a concurrent upgrade.
              eq(analyticsAttributions.clientId, existingRow.clientId),
              sql`${analyticsAttributions.sessionId} is not distinct from ${existingRow.sessionId ?? null}`,
              sql`${analyticsAttributions.authorId} is not distinct from ${existingRow.authorId ?? null}`,
              sql`(${analyticsAttributions.latestAttributionAt} is null or ${analyticsAttributions.latestAttributionAt} <= ${now.toISOString()}::timestamptz)`,
              isNull(analyticsAttributions.revokedAt),
              advertisingGranted ? isNull(analyticsAttributions.advertisingRevokedAt) : undefined,
              consentEvidence
                ? sql`(${analyticsAttributions.consentChoiceAt} is null or ${analyticsAttributions.consentChoiceAt} <= ${consentEvidence.consentChoiceAt.toISOString()}::timestamptz)`
                : undefined,
            ),
          )
          .returning({ attributionId: analyticsAttributions.attributionId })
      : [];
    let attribution = existing;
    if (existingRow && !existing) {
      // A concurrent retry may have won the update. Acknowledge its receipt
      // without changing it if it still represents this request's grant and pair.
      stage = 'concurrent_receipt_lookup';
      const [winner] =
        candidate === existingRow.attributionId
          ? await db
              .select()
              .from(analyticsAttributions)
              .where(eq(analyticsAttributions.attributionId, existingRow.attributionId))
              .limit(1)
          : [];
      if (
        !winner ||
        winner.revokedAt ||
        winner.expiresAt <= new Date() ||
        winner.authorId !== existingRow.authorId ||
        winner.consentVersion !== consentEvidence.consentVersion ||
        winner.consentChoiceAt?.getTime() !== consentEvidence.consentChoiceAt.getTime() ||
        winner.consent.analyticsStorage !== consent.analyticsStorage ||
        winner.consent.adUserData !== consent.adUserData ||
        winner.consent.adPersonalization !== consent.adPersonalization ||
        (advertisingGranted && winner.advertisingRevokedAt) ||
        (complete &&
          (winner.clientId !== complete.clientId || winner.sessionId !== complete.sessionId))
      )
        return NextResponse.json({ captured: false }, { status: 202 });
      attribution = { attributionId: winner.attributionId };
    } else if (!existing) {
      stage = 'receipt_insert';
      const insert = db.insert(analyticsAttributions).values({
        ...insertValues,
        attributionId: candidate,
        authorId: author?.authorId,
      });
      const [inserted] = await (
        candidate
          ? insert.onConflictDoNothing({ target: analyticsAttributions.attributionId })
          : insert
      ).returning({ attributionId: analyticsAttributions.attributionId });
      if (!inserted && candidate && !retryBody) return capture(request, diagnostics, body);
      attribution = inserted;
    }
    if (!attribution) return NextResponse.json({ captured: false }, { status: 202 });

    if (!existingRow || (existing && !existingRow.sessionId && sessionId)) {
      console.info('[Analytics] receipt', {
        state: sessionId ? 'ready' : 'pending',
        operation: existingRow ? 'upgraded' : 'created',
      });
    }
    stage = 'response';
    const response = NextResponse.json({ captured: true });
    response.cookies.set('mythoria_attribution', attribution.attributionId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: STORY_SHARE_MAX_AGE_SECONDS,
    });
    return response;
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: 'Invalid attribution data' }, { status: 400 });
    }
    const unavailable = stage === 'receipt_lookup' && transientLookup(error);
    attributionLogger.error('Failed to capture analytics attribution', {
      ...(stage === 'receipt_lookup' && {
        lookupMs: Math.round(performance.now() - lookupStarted),
        lookupRetried,
        transient: unavailable,
      }),
      severity: 'ERROR',
      requestId: diagnostics.requestId,
      stage,
      elapsedMs: Math.round(performance.now() - diagnostics.started),
      retry: Boolean(retryBody),
      errorType: error instanceof Error ? error.constructor.name : typeof error,
      sqlState: sqlState(error),
    });
    if (unavailable)
      return NextResponse.json(
        { captured: false },
        { status: 202, headers: { 'x-request-id': diagnostics.requestId } },
      );
    return NextResponse.json(
      { error: 'Attribution capture failed' },
      { status: 500, headers: { 'x-request-id': diagnostics.requestId } },
    );
  }
}
