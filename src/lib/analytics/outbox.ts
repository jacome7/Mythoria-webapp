import { reviewLegacyFailure } from '@/lib/direct-payments/review';
import { createHash, randomUUID } from 'crypto';
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  isNull,
  lt,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '@/db';
import { restoreDirectOrder } from '@/lib/direct-payments';
import {
  analyticsOutbox,
  analyticsAttributions,
  fiscalDocuments,
  paymentOrders,
  qualifiedShareOpens,
  stories,
  storyGenerationRequests,
  type AnalyticsConsent,
} from '@/db/schema';
import { publishStoryRequest } from '@/lib/pubsub';
import { draftPremiumBookMarker, premiumBookType } from '@/lib/premium-children-book/contract';
import {
  deliverAdConversions,
  fanOutAdConversions,
  safeAdErrorMessage,
  scrubPaymentOrderAdContext,
} from '@/lib/openai-ads/outbox';
import { buildPaymentOrderPurchasePayload } from '@/db/services/payment';
import { ga4Service } from './ga4';
import {
  getProductionAnalyticsStart,
  getServerAnalyticsDestination,
  isGaClientId,
} from './destinations';
import { ANALYTICS_BASE_URL, sanitizeAnalyticsPageUrl } from './page-context';
import { analyticsReference } from './reference';
import {
  isStoryShareMethod,
  isStoryShareScope,
  storyShareEventParams,
  storyShareFromCampaign,
} from './story-share';

const MAX_DELIVERY_ATTEMPTS = 8;
const BATCH_SIZE = 25;
const ABANDONED_PUBLISH_CLAIM_MS = 5 * 60 * 1000;
const ABANDONED_ANALYTICS_CLAIM_MS = 5 * 60 * 1000;
const ATTRIBUTION_GRACE_MS = 24 * 60 * 60 * 1000;
const ATTRIBUTION_RETRY_MS = 5 * 60 * 1000;

export { signUpOutboxEntry } from './signup';

const retryAt = (attempts: number): Date => {
  const delayMinutes = Math.min(60, 2 ** Math.max(0, attempts));
  return new Date(Date.now() + delayMinutes * 60_000);
};

const eventReference = (dedupeKey: string): string =>
  createHash('sha256').update(dedupeKey).digest('hex').slice(0, 12);

function logAnalyticsOutcome(
  entry: { dedupeKey: string; eventName: string },
  outcome: string,
  details: Record<string, unknown> = {},
): void {
  console.info('[AnalyticsOutbox]', {
    eventName: entry.eventName,
    eventRef: eventReference(entry.dedupeKey),
    outcome,
    ...details,
  });
}

function storyShareParamsForEvent(
  attribution: typeof analyticsAttributions.$inferSelect | undefined,
  occurredAt: Date,
): Record<string, string> {
  if (
    !attribution?.storyShareTouchedAt ||
    attribution.storyShareTouchedAt >= occurredAt ||
    !attribution.storyShareExpiresAt ||
    attribution.storyShareExpiresAt <= occurredAt ||
    !attribution.storyShareItemId ||
    !attribution.storyShareMethod ||
    !attribution.storyShareScope
  ) {
    return {};
  }
  const medium =
    attribution.storyShareMethod === 'whatsapp' || attribution.storyShareMethod === 'facebook'
      ? 'social'
      : attribution.storyShareMethod === 'email'
        ? 'email'
        : 'referral';
  const context = storyShareFromCampaign({
    utm_source: attribution.storyShareMethod,
    utm_medium: medium,
    utm_campaign: 'story_share',
    utm_id: attribution.storyShareItemId,
    utm_content: attribution.storyShareScope,
  });
  return context
    ? { story_share_attribution: 'within_30d', ...storyShareEventParams(context) }
    : {};
}

// Fiscal issuance runs independently of capture. Never estimate an allocation while it is pending.
async function invoiceParams(entry: typeof analyticsOutbox.$inferSelect) {
  const [record] = await db
    .select({ order: paymentOrders, invoice: fiscalDocuments })
    .from(paymentOrders)
    .leftJoin(fiscalDocuments, eq(fiscalDocuments.orderId, paymentOrders.orderId))
    .where(
      and(
        eq(paymentOrders.orderId, String(entry.params.transaction_id)),
        eq(paymentOrders.authorId, entry.authorId ?? '00000000-0000-0000-0000-000000000000'),
        eq(paymentOrders.status, 'completed'),
      ),
    )
    .limit(1);
  if (!record) return 'invoice_mismatch';
  const { invoice, order } = record;
  if (!invoice || ['draft', 'pending', 'issuing', 'failed'].includes(invoice.status))
    return 'invoice_pending';
  const purchase = buildPaymentOrderPurchasePayload(order, undefined, invoice);
  if (!purchase) return 'invoice_mismatch';
  const params = { ...entry.params };
  delete params.awaiting_invoice;
  if (entry.eventName === 'purchase') return { ...params, ...purchase };
  const amount = params.refund_cents;
  delete params.refund_cents;
  const gross = Math.round((purchase.value + purchase.tax + (purchase.shipping ?? 0)) * 100);
  if (
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    amount > gross ||
    (amount !== gross && (purchase.tax || purchase.shipping))
  )
    return 'refund_allocation_unknown';
  return {
    ...params,
    currency: purchase.currency,
    value: amount === gross ? purchase.value : amount / 100,
    tax: purchase.tax,
    shipping: purchase.shipping ?? 0,
    ...(amount === gross && { items: purchase.items }),
  };
}

export async function deliverAnalytics(): Promise<{
  delivered: number;
  failed: number;
  skipped: number;
  deferred: number;
}> {
  if (!getServerAnalyticsDestination()) return { delivered: 0, failed: 0, skipped: 0, deferred: 0 };
  const productionStart =
    process.env.ANALYTICS_DELIVERY_TARGET === 'production'
      ? getProductionAnalyticsStart()
      : undefined;
  if (process.env.ANALYTICS_DELIVERY_TARGET === 'production' && !productionStart) {
    return { delivered: 0, failed: 0, skipped: 0, deferred: 0 };
  }
  const now = new Date();
  const abandonedBefore = new Date(now.getTime() - ABANDONED_ANALYTICS_CLAIM_MS);
  const entries = await db
    .select()
    .from(analyticsOutbox)
    .where(
      and(
        isNull(analyticsOutbox.deliveredAt),
        isNull(analyticsOutbox.skippedAt),
        productionStart ? gte(analyticsOutbox.occurredAt, productionStart) : undefined,
        lte(analyticsOutbox.availableAt, now),
        lt(analyticsOutbox.attempts, MAX_DELIVERY_ATTEMPTS),
        or(isNull(analyticsOutbox.claimedAt), lte(analyticsOutbox.claimedAt, abandonedBefore)),
      ),
    )
    .orderBy(asc(analyticsOutbox.occurredAt))
    .limit(BATCH_SIZE);

  let delivered = 0;
  let failed = 0;
  let skipped = 0;
  let deferred = 0;

  for (const entry of entries) {
    // Keep an independent guard as well as the database predicate for the claim.
    if (productionStart && entry.occurredAt < productionStart) continue;
    const claimTime = new Date();
    const claimToken = randomUUID();
    const [claimed] = await db
      .update(analyticsOutbox)
      .set({ claimToken, claimedAt: claimTime })
      .where(
        and(
          eq(analyticsOutbox.outboxId, entry.outboxId),
          isNull(analyticsOutbox.deliveredAt),
          isNull(analyticsOutbox.skippedAt),
          productionStart ? gte(analyticsOutbox.occurredAt, productionStart) : undefined,
          lte(analyticsOutbox.availableAt, claimTime),
          lt(analyticsOutbox.attempts, MAX_DELIVERY_ATTEMPTS),
          or(isNull(analyticsOutbox.claimedAt), lte(analyticsOutbox.claimedAt, abandonedBefore)),
        ),
      )
      .returning();
    if (!claimed) continue;

    logAnalyticsOutcome(claimed, 'claimed', { attempts: claimed.attempts });
    const claimWhere = and(
      eq(analyticsOutbox.outboxId, claimed.outboxId),
      eq(analyticsOutbox.claimToken, claimToken),
    );

    if (claimed.consent?.analyticsStorage !== 'granted') {
      await db
        .update(analyticsOutbox)
        .set({
          skippedAt: new Date(),
          claimToken: null,
          claimedAt: null,
          suppressionReason: claimed.suppressionReason ?? 'consent_missing',
          lastError: 'Analytics storage was not granted',
        })
        .where(claimWhere);
      logAnalyticsOutcome(claimed, 'skipped', { reason: 'analytics_storage_not_granted' });
      skipped += 1;
      continue;
    }

    // Provider callbacks may be reordered. Never send a refund without its original purchase.
    if (claimed.eventName === 'refund') {
      const [purchase] = await db
        .select()
        .from(analyticsOutbox)
        .where(
          and(
            eq(analyticsOutbox.dedupeKey, 'purchase:' + String(claimed.params.transaction_id)),
            eq(
              analyticsOutbox.authorId,
              claimed.authorId ?? '00000000-0000-0000-0000-000000000000',
            ),
          ),
        )
        .limit(1);
      if (!purchase?.deliveredAt) {
        const terminal =
          !!purchase?.skippedAt ||
          Date.now() - claimed.occurredAt.getTime() >= ATTRIBUTION_GRACE_MS;
        await db
          .update(analyticsOutbox)
          .set({
            claimToken: null,
            claimedAt: null,
            ...(terminal
              ? { skippedAt: new Date(), suppressionReason: 'purchase_unavailable' }
              : { availableAt: new Date(Date.now() + ATTRIBUTION_RETRY_MS) }),
          })
          .where(claimWhere);
        if (terminal) skipped++;
        else deferred++;
        continue;
      }
    }
    const commerce = ['begin_checkout', 'purchase', 'refund'].includes(claimed.eventName);
    const authEntry = claimed.eventName === 'sign_up_started' || claimed.eventName === 'login';
    const shareEvent = ['share', 'story_share_open', 'story_share_qualified_open'].includes(
      claimed.eventName,
    );
    // Generation and print requests copy their server-verified identity into
    // both the request and its terminal event. Never enrich a failed snapshot.
    const actionGrant = claimed.consent.actionGrantMs;
    const action =
      actionGrant !== undefined &&
      !commerce &&
      !authEntry &&
      !shareEvent &&
      claimed.eventName !== 'sign_up';
    const frozen = commerce || authEntry || claimed.eventName === 'sign_up' || action;
    let effectiveEntry = claimed;
    if (commerce && claimed.params.awaiting_invoice === true) {
      const params = await invoiceParams(claimed);
      if (typeof params === 'string') {
        const pending =
          params === 'invoice_pending' &&
          Date.now() - claimed.occurredAt.getTime() < ATTRIBUTION_GRACE_MS;
        await db
          .update(analyticsOutbox)
          .set({
            claimToken: null,
            claimedAt: null,
            ...(pending
              ? { availableAt: new Date(Date.now() + ATTRIBUTION_RETRY_MS), lastError: params }
              : {
                  skippedAt: new Date(),
                  suppressionReason: params === 'invoice_pending' ? 'invoice_unavailable' : params,
                }),
          })
          .where(claimWhere);
        if (pending) deferred++;
        else skipped++;
        continue;
      }
      effectiveEntry = { ...claimed, params };
    }
    if (authEntry) {
      const params = { ...claimed.params };
      delete params.consent_version;
      delete params.consent_choice_at;
      effectiveEntry = { ...claimed, params };
    }
    let effectiveAttribution: typeof analyticsAttributions.$inferSelect | undefined;
    if (!frozen && !shareEvent && effectiveEntry.authorId && effectiveEntry.attributionId) {
      const eventTimeConditions = [
        isNull(analyticsAttributions.revokedAt),
        lte(analyticsAttributions.createdAt, effectiveEntry.occurredAt),
        gt(analyticsAttributions.expiresAt, effectiveEntry.occurredAt),
        or(
          isNull(analyticsAttributions.latestAttributionAt),
          lte(analyticsAttributions.latestAttributionAt, effectiveEntry.occurredAt),
        ),
        or(
          isNull(analyticsAttributions.authorId),
          eq(analyticsAttributions.authorId, effectiveEntry.authorId),
        ),
      ];
      const [attribution] = await db
        .select()
        .from(analyticsAttributions)
        .where(
          and(
            eq(analyticsAttributions.attributionId, effectiveEntry.attributionId),
            ...eventTimeConditions,
          ),
        )
        .limit(1);
      if (attribution && isGaClientId(attribution.clientId) && attribution.sessionId) {
        // Never rewrite an identity that was already captured with the event. Comparing
        // after enrichment would only compare the receipt with its own copied values.
        if (
          (effectiveEntry.clientId && effectiveEntry.clientId !== attribution.clientId) ||
          (effectiveEntry.sessionId && effectiveEntry.sessionId !== attribution.sessionId)
        ) {
          await db
            .update(analyticsOutbox)
            .set({
              skippedAt: new Date(),
              suppressionReason: 'receipt_unavailable',
              claimToken: null,
              claimedAt: null,
              lastError: 'Recorded analytics identity does not match the linked receipt',
            })
            .where(claimWhere);
          logAnalyticsOutcome(effectiveEntry, 'skipped', { reason: 'identity_mismatch' });
          skipped += 1;
          continue;
        }
        effectiveAttribution = attribution;
        const primaryIntent = attribution.firstPrimaryIntent || attribution.primaryIntent;
        const pageLocation = attribution.latestPath
          ? sanitizeAnalyticsPageUrl(`${ANALYTICS_BASE_URL}${attribution.latestPath}`)
          : undefined;
        const pageReferrer = attribution.latestReferrerPath
          ? sanitizeAnalyticsPageUrl(`${ANALYTICS_BASE_URL}${attribution.latestReferrerPath}`)
          : undefined;
        const params = {
          ...effectiveEntry.params,
          ...(primaryIntent && typeof effectiveEntry.params.primary_intent !== 'string'
            ? { primary_intent: primaryIntent }
            : {}),
          ...storyShareParamsForEvent(attribution, effectiveEntry.occurredAt),
        };
        const [enriched] = await db
          .update(analyticsOutbox)
          .set({
            attributionId: attribution.attributionId,
            clientId: attribution.clientId,
            sessionId: attribution.sessionId,
            consent: attribution.consent,
            pageLocation: effectiveEntry.pageLocation || pageLocation,
            pageReferrer: effectiveEntry.pageReferrer || pageReferrer,
            engagementTimeMsec: effectiveEntry.engagementTimeMsec || attribution.engagementTimeMsec,
            params,
            lastError: null,
          })
          .where(claimWhere)
          .returning();
        if (!enriched) continue;
        effectiveEntry = enriched;
        logAnalyticsOutcome(effectiveEntry, 'context_enriched');
      }
    }

    if (
      !frozen &&
      !shareEvent &&
      !effectiveAttribution &&
      effectiveEntry.attributionId &&
      effectiveEntry.authorId
    ) {
      const [storyShareAttribution] = await db
        .select()
        .from(analyticsAttributions)
        .where(
          and(
            eq(analyticsAttributions.attributionId, effectiveEntry.attributionId),
            isNull(analyticsAttributions.revokedAt),
            lte(analyticsAttributions.createdAt, effectiveEntry.occurredAt),
            gt(analyticsAttributions.storyShareExpiresAt, effectiveEntry.occurredAt),
            or(
              isNull(analyticsAttributions.authorId),
              eq(analyticsAttributions.authorId, effectiveEntry.authorId),
            ),
          ),
        )
        .limit(1);
      const shareParams = storyShareParamsForEvent(
        storyShareAttribution,
        effectiveEntry.occurredAt,
      );
      if (Object.keys(shareParams).length) {
        const [enriched] = await db
          .update(analyticsOutbox)
          .set({ params: { ...effectiveEntry.params, ...shareParams }, lastError: null })
          .where(claimWhere)
          .returning();
        if (!enriched) continue;
        effectiveEntry = enriched;
        logAnalyticsOutcome(effectiveEntry, 'share_context_enriched');
      }
    }

    const requiresSessionAttribution = Boolean(effectiveEntry.attributionId);
    const missingDeliveryContext =
      (action && (!actionGrant || !effectiveEntry.authorId || !effectiveEntry.sessionId)) ||
      !effectiveEntry.clientId ||
      !effectiveEntry.engagementTimeMsec ||
      (requiresSessionAttribution && !effectiveEntry.sessionId);
    if (missingDeliveryContext) {
      const attributionDeadline = new Date(
        (effectiveAttribution?.createdAt || effectiveEntry.occurredAt).getTime() +
          ATTRIBUTION_GRACE_MS,
      );
      const graceExpired = Date.now() >= attributionDeadline.getTime();
      if (!frozen && !graceExpired && effectiveEntry.authorId) {
        const availableAt = new Date(
          Math.min(Date.now() + ATTRIBUTION_RETRY_MS, attributionDeadline.getTime()),
        );
        await db
          .update(analyticsOutbox)
          .set({
            availableAt,
            claimToken: null,
            claimedAt: null,
            lastError: 'Awaiting explicit session-linked analytics context',
          })
          .where(claimWhere);
        logAnalyticsOutcome(effectiveEntry, 'deferred_context');
        deferred += 1;
        continue;
      }

      await db
        .update(analyticsOutbox)
        .set({
          skippedAt: new Date(),
          claimToken: null,
          claimedAt: null,
          suppressionReason: 'session_unavailable',
          lastError: 'Explicit session-linked analytics context was unavailable before deadline',
        })
        .where(claimWhere);
      logAnalyticsOutcome(effectiveEntry, 'skipped', { reason: 'attribution_unavailable' });
      skipped += 1;
      continue;
    }

    if (!effectiveEntry.attributionId || !isGaClientId(effectiveEntry.clientId)) {
      const suppressionReason = effectiveEntry.attributionId
        ? 'ga_client_unavailable'
        : 'receipt_unavailable';
      await db
        .update(analyticsOutbox)
        .set({
          skippedAt: new Date(),
          suppressionReason,
          claimToken: null,
          claimedAt: null,
        })
        .where(claimWhere);
      logAnalyticsOutcome(effectiveEntry, 'skipped', { reason: suppressionReason });
      skipped += 1;
      continue;
    }

    // Only attach a qualified read on this exact receipt before the business event.
    // The original paid campaign, client and session stay frozen.
    if (
      process.env.GROWTH_MEASUREMENT_V2_ENABLED === 'true' &&
      effectiveEntry.authorId &&
      (claimed.eventName === 'sign_up' || claimed.eventName === 'purchase')
    ) {
      const [read] = await db
        .select()
        .from(qualifiedShareOpens)
        .where(
          and(
            eq(qualifiedShareOpens.receiptId, effectiveEntry.attributionId),
            eq(qualifiedShareOpens.authorId, effectiveEntry.authorId),
            gte(
              qualifiedShareOpens.openedAt,
              new Date(claimed.occurredAt.getTime() - 30 * 86400000),
            ),
            lt(qualifiedShareOpens.openedAt, claimed.occurredAt),
          ),
        )
        .orderBy(desc(qualifiedShareOpens.openedAt), desc(qualifiedShareOpens.openId))
        .limit(1);
      if (read && isStoryShareMethod(read.method) && isStoryShareScope(read.scope)) {
        effectiveEntry.params = {
          ...effectiveEntry.params,
          story_share_attribution: 'within_30d',
          ...storyShareEventParams({
            method: read.method,
            scope: read.scope,
            itemId: analyticsReference(read.storyId),
          }),
        };
      }
    }

    const event = {
      eventName: effectiveEntry.eventName,
      clientId: effectiveEntry.clientId!,
      ...(effectiveEntry.sessionId ? { sessionId: effectiveEntry.sessionId } : {}),
      requireSessionAttribution: requiresSessionAttribution,
      ...(effectiveEntry.pageLocation ? { pageLocation: effectiveEntry.pageLocation } : {}),
      ...(effectiveEntry.pageReferrer ? { pageReferrer: effectiveEntry.pageReferrer } : {}),
      engagementTimeMsec: effectiveEntry.engagementTimeMsec!,
      consent: claimed.consent,
      occurredAt: effectiveEntry.occurredAt,
      params: effectiveEntry.params,
    };
    const attributionId = effectiveEntry.attributionId;
    const withCurrentConsent = (send: typeof ga4Service.sendEvent) =>
      db.transaction(async (tx) => {
        // Recheck the runtime gate immediately before each external request.
        const currentStart =
          process.env.ANALYTICS_DELIVERY_TARGET === 'production'
            ? getProductionAnalyticsStart()
            : undefined;
        if (
          !getServerAnalyticsDestination() ||
          (process.env.ANALYTICS_DELIVERY_TARGET === 'production' &&
            (!currentStart || event.occurredAt < currentStart))
        )
          return 'destination_disabled' as const;
        // Sharing the receipt lock establishes a cutoff at revoke acknowledgment. Keep only
        // a bounded network request inside each transaction and recheck between the two sends.
        const [receipt] = await tx
          .select()
          .from(analyticsAttributions)
          .where(
            and(
              eq(analyticsAttributions.attributionId, attributionId),
              isNull(analyticsAttributions.revokedAt),
              lte(analyticsAttributions.createdAt, event.occurredAt),
              gt(analyticsAttributions.expiresAt, new Date()),
              gt(analyticsAttributions.expiresAt, event.occurredAt),
              claimed.eventName === 'sign_up'
                ? sql`exists(select 1 from analytics_signup_handoffs h where h.author_id=${effectiveEntry.authorId} and h.attribution_id=${attributionId} and h.consumed_at is not null and h.consent_version=${analyticsAttributions.consentVersion} and h.consent_choice_at=${analyticsAttributions.consentChoiceAt} and h.client_id=${event.clientId} and h.session_id=${event.sessionId} and h.occurred_at<=${event.occurredAt.toISOString()}::timestamptz)`
                : undefined,
              commerce
                ? sql`exists(select 1 from payment_orders p where p.order_id::text=${event.eventName === 'begin_checkout' ? claimed.dedupeKey.slice('begin_checkout:'.length) : String(event.params.transaction_id ?? '')}
              and p.author_id=${effectiveEntry.authorId}
              and p.metadata#>>'{analytics,attribution_id}'=${attributionId}
              and p.metadata#>>'{analytics,client_id}'=${event.clientId}
              and p.metadata#>>'{analytics,session_id}'=${String(event.sessionId)}
              and p.metadata#>>'{analytics,consent_version}'=${analyticsAttributions.consentVersion}::text
              and (p.metadata#>>'{analytics,consent_granted_at}')::timestamptz=${analyticsAttributions.consentChoiceAt}
              and p.metadata#>>'{analytics,analytics_storage}'='granted')`
                : undefined,
              authEntry
                ? undefined
                : frozen
                  ? eq(
                      analyticsAttributions.authorId,
                      effectiveEntry.authorId ?? '00000000-0000-0000-0000-000000000000',
                    )
                  : or(
                      isNull(analyticsAttributions.latestAttributionAt),
                      lte(analyticsAttributions.latestAttributionAt, event.occurredAt),
                    ),
              effectiveEntry.authorId
                ? or(
                    isNull(analyticsAttributions.authorId),
                    eq(analyticsAttributions.authorId, effectiveEntry.authorId),
                  )
                : undefined,
            ),
          )
          .for('share');
        if (
          !receipt ||
          (action &&
            (receipt.consentVersion !== 3 ||
              receipt.consentChoiceAt?.getTime() !== actionGrant ||
              receipt.authorId !== effectiveEntry.authorId ||
              !actionGrant ||
              actionGrant > event.occurredAt.getTime())) ||
          (authEntry &&
            (receipt.consentVersion !== claimed.params.consent_version ||
              !receipt.consentChoiceAt ||
              receipt.consentChoiceAt.toISOString() !== claimed.params.consent_choice_at)) ||
          (!frozen &&
            (receipt.clientId !== event.clientId || receipt.sessionId !== event.sessionId)) ||
          receipt.consent.analyticsStorage !== 'granted'
        )
          return undefined;
        return send({
          ...event,
          consent: {
            analyticsStorage: 'granted',
            adUserData:
              !receipt.advertisingRevokedAt && receipt.consent.adUserData === 'granted'
                ? event.consent.adUserData
                : 'denied',
            adPersonalization:
              !receipt.advertisingRevokedAt && receipt.consent.adPersonalization === 'granted'
                ? event.consent.adPersonalization
                : 'denied',
          },
        });
      });

    const validation = await withCurrentConsent(ga4Service.validateEvent);
    const result =
      validation && validation !== 'destination_disabled' && validation.ok
        ? await withCurrentConsent(ga4Service.sendEvent)
        : validation;
    if (result === 'destination_disabled') {
      await db
        .update(analyticsOutbox)
        .set({ claimToken: null, claimedAt: null, lastError: 'Analytics destination disabled' })
        .where(claimWhere);
      deferred += 1;
      continue;
    }
    if (!result) {
      await db
        .update(analyticsOutbox)
        .set({
          skippedAt: new Date(),
          suppressionReason: 'receipt_unavailable',
          claimToken: null,
          claimedAt: null,
        })
        .where(claimWhere);
      logAnalyticsOutcome(effectiveEntry, 'skipped', { reason: 'receipt_unavailable' });
      skipped += 1;
      continue;
    }

    if (result.ok) {
      // GA4 2xx acknowledges transport only. End-to-end ingestion is verified by the release probe.
      await db
        .update(analyticsOutbox)
        .set({
          deliveredAt: new Date(),
          ...(claimed.params.awaiting_invoice === true && { params: effectiveEntry.params }),
          attempts: effectiveEntry.attempts + 1,
          claimToken: null,
          claimedAt: null,
          lastError: null,
        })
        .where(claimWhere);
      logAnalyticsOutcome(effectiveEntry, 'transport_delivered', {
        attempts: effectiveEntry.attempts + 1,
        // A delayed capture or refund still belongs to the original sale.
        // Do not infer online session attribution from a successful HTTP response.
        ...(event.sessionId && {
          withinSessionAttributionWindow:
            event.occurredAt.getTime() >= event.sessionId * 1000 &&
            Date.now() - event.sessionId * 1000 < 24 * 60 * 60 * 1000,
        }),
      });
      delivered += 1;
    } else {
      // A lost collection acknowledgement is not proof the vendor discarded the event.
      const uncertain =
        frozen &&
        validation &&
        validation !== 'destination_disabled' &&
        validation.ok &&
        result.errors.includes('GA4 network request failed');
      const attempts = effectiveEntry.attempts + 1;
      await db
        .update(analyticsOutbox)
        .set({
          attempts,
          availableAt: retryAt(attempts),
          claimToken: null,
          claimedAt: null,
          lastError: result.errors.join('; ').slice(0, 2000),
          ...(uncertain || attempts >= MAX_DELIVERY_ATTEMPTS
            ? {
                skippedAt: new Date(),
                suppressionReason: uncertain
                  ? 'delivery_unknown'
                  : validation && validation !== 'destination_disabled' && validation.ok
                    ? 'transport_failed'
                    : 'validation_failed',
              }
            : {}),
        })
        .where(claimWhere);
      logAnalyticsOutcome(effectiveEntry, 'failed', {
        attempts,
        validationErrors: result.errors.length,
      });
      failed += 1;
    }
  }

  return { delivered, failed, skipped, deferred };
}

export async function compensateGeneration(
  runId: string,
  publishFailure?: { claimedAt: Date; attempts: number; message: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    // SGW activates a premium run under the same story-then-request lock order.
    await tx
      .select({ storyId: stories.storyId })
      .from(stories)
      .innerJoin(storyGenerationRequests, eq(storyGenerationRequests.storyId, stories.storyId))
      .where(eq(storyGenerationRequests.runId, runId))
      .for('update', { of: stories });
    const [request] = await tx
      .select()
      .from(storyGenerationRequests)
      .where(
        and(
          eq(storyGenerationRequests.runId, runId),
          eq(storyGenerationRequests.status, publishFailure ? 'publishing' : 'delivery_failed'),
          publishFailure
            ? eq(storyGenerationRequests.updatedAt, publishFailure.claimedAt)
            : undefined,
          isNull(storyGenerationRequests.compensatedAt),
          isNull(storyGenerationRequests.terminalAt),
        ),
      )
      .for('update');
    if (!request) return;

    let compensated = true;
    if (request.creditsSpent > 0 || request.directOrderId) {
      const [unclaimed] = await tx
        .update(stories)
        .set({
          status: 'draft',
          storyGenerationStatus: 'failed',
          features: sql`case when ${stories.features} ? 'premiumBook'
            then jsonb_set(${stories.features}, '{premiumBook}', ${JSON.stringify(draftPremiumBookMarker)}::jsonb)
            else ${stories.features} end`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(stories.storyId, request.storyId),
            eq(stories.authorId, request.authorId),
            eq(stories.status, 'writing'),
            eq(stories.storyGenerationStatus, 'queued'),
            sql`(not coalesce(${stories.features} ? 'premiumBook', false) or (
            ${stories.features}->'premiumBook'->>'state' = 'queued' and
            ${stories.features}->'premiumBook'->>'revision' = ${runId}
          ))`,
          ),
        )
        .returning({ storyId: stories.storyId });
      if (!unclaimed) {
        // The broker can deliver despite reporting a failure. Allow terminal reconciliation.
        await tx
          .update(storyGenerationRequests)
          .set({
            status: 'published',
            ...(publishFailure && {
              publishAttempts: publishFailure.attempts,
              lastError: publishFailure.message,
            }),
            updatedAt: new Date(),
          })
          .where(eq(storyGenerationRequests.runId, runId));
        return;
      }
      if (request.directOrderId) {
        await restoreDirectOrder(
          { authorId: request.authorId, orderId: request.directOrderId, actionId: runId },
          tx,
        );
      } else {
        compensated = await reviewLegacyFailure(tx, 'story', request);
      }
    } else {
      // Admin/MCP restarts spend no credits. Preserve the last published story
      // while exposing the failed regeneration attempt.
      await tx
        .update(stories)
        .set({ storyGenerationStatus: 'failed', updatedAt: new Date() })
        .where(eq(stories.storyId, request.storyId));
    }

    await tx
      .update(storyGenerationRequests)
      .set({
        status: 'delivery_failed',
        ...(publishFailure && {
          publishAttempts: publishFailure.attempts,
          lastError: publishFailure.message,
        }),
        compensatedAt: compensated ? new Date() : null,
        terminalAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(storyGenerationRequests.runId, runId));
  });
}

export async function publishGenerations(
  localPremiumRunId?: string,
): Promise<{ published: number; failed: number }> {
  const localHold = new Date('9999-01-01T00:00:00.000Z');
  if (localPremiumRunId && process.env.MYTHORIA_LOCAL_PREMIUM !== 'true') {
    throw new Error('Local premium publishing requires the local test environment');
  }
  const localScope = localPremiumRunId
    ? and(
        eq(storyGenerationRequests.runId, localPremiumRunId),
        eq(storyGenerationRequests.availableAt, localHold),
      )
    : undefined;
  const now = new Date();
  const abandonedBefore = new Date(now.getTime() - ABANDONED_PUBLISH_CLAIM_MS);
  const requests = await db
    .select({
      ...getTableColumns(storyGenerationRequests),
      premium: sql<boolean>`exists (
        select 1 from "stories" as "generation_story"
        where "generation_story"."story_id" = "story_generation_requests"."story_id"
          and "generation_story"."features"->'premiumBook'->>'type' = ${premiumBookType}
          and "generation_story"."features"->'premiumBook'->>'revision' = "story_generation_requests"."run_id"::text
      )`,
    })
    .from(storyGenerationRequests)
    .where(
      and(
        localScope,
        or(
          and(
            eq(storyGenerationRequests.status, 'delivery_failed'),
            isNull(storyGenerationRequests.compensatedAt),
            isNull(storyGenerationRequests.terminalAt),
          ),
          and(
            or(
              eq(storyGenerationRequests.status, 'queued'),
              eq(storyGenerationRequests.status, 'retrying'),
              and(
                eq(storyGenerationRequests.status, 'publishing'),
                lte(storyGenerationRequests.updatedAt, abandonedBefore),
              ),
            ),
            lte(storyGenerationRequests.availableAt, localScope ? localHold : now),
            lt(storyGenerationRequests.publishAttempts, MAX_DELIVERY_ATTEMPTS),
          ),
        ),
      ),
    )
    .orderBy(asc(storyGenerationRequests.createdAt))
    .limit(BATCH_SIZE);

  let published = 0;
  let failed = 0;
  for (const request of requests) {
    if (request.status === 'delivery_failed') {
      await compensateGeneration(request.runId);
      continue;
    }
    const claimTime = new Date();
    const [claimed] = await db
      .update(storyGenerationRequests)
      .set({ status: 'publishing', updatedAt: claimTime })
      .where(
        and(
          eq(storyGenerationRequests.runId, request.runId),
          localScope,
          or(
            eq(storyGenerationRequests.status, 'queued'),
            eq(storyGenerationRequests.status, 'retrying'),
            and(
              eq(storyGenerationRequests.status, 'publishing'),
              lte(storyGenerationRequests.updatedAt, abandonedBefore),
            ),
          ),
          lte(storyGenerationRequests.availableAt, localScope ? localHold : claimTime),
          lt(storyGenerationRequests.publishAttempts, MAX_DELIVERY_ATTEMPTS),
        ),
      )
      .returning();
    if (!claimed) continue;

    let messageId: string;
    try {
      messageId = await publishStoryRequest({
        storyId: claimed.storyId,
        runId: claimed.runId,
        ...(request.premium ? { bookType: premiumBookType } : {}),
      });
    } catch (error) {
      const attempts = claimed.publishAttempts + 1;
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
      if (attempts >= MAX_DELIVERY_ATTEMPTS) {
        // Keep the claim recoverable until the story reset, refund and terminal request commit.
        await compensateGeneration(claimed.runId, { claimedAt: claimTime, attempts, message });
      } else {
        await db
          .update(storyGenerationRequests)
          .set({
            status: 'retrying',
            publishAttempts: attempts,
            availableAt: localScope ? localHold : retryAt(attempts),
            lastError: message,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(storyGenerationRequests.runId, claimed.runId),
              eq(storyGenerationRequests.status, 'publishing'),
              eq(storyGenerationRequests.updatedAt, claimTime),
            ),
          );
      }
      failed += 1;
      continue;
    }

    try {
      await db
        .update(storyGenerationRequests)
        .set({
          status: 'published',
          messageId,
          publishedAt: new Date(),
          publishAttempts: claimed.publishAttempts + 1,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(storyGenerationRequests.runId, claimed.runId),
            eq(storyGenerationRequests.status, 'publishing'),
            eq(storyGenerationRequests.updatedAt, claimTime),
          ),
        );
      published += 1;
    } catch {
      // The broker accepted the message. A failed acknowledgement write is safe to retry.
      console.error('Story queue acknowledgement could not be recorded', { runId: claimed.runId });
      failed += 1;
    }
  }
  return { published, failed };
}

async function drainAdConversions() {
  // OpenAI Ads delivery is isolated: its failures must never break GA4 or generation draining.
  let fanOut: { created: number } | { error: string };
  try {
    fanOut = await fanOutAdConversions();
  } catch (error) {
    console.error('[AdConversionOutbox] fan-out failed', { error: safeAdErrorMessage(error) });
    fanOut = { error: 'fan_out_failed' };
  }
  let delivery: Awaited<ReturnType<typeof deliverAdConversions>> | { error: string };
  try {
    delivery = await deliverAdConversions();
  } catch (error) {
    console.error('[AdConversionOutbox] delivery failed', { error: safeAdErrorMessage(error) });
    delivery = { error: 'delivery_failed' };
  }
  let paymentScrub: { scrubbed: number } | { error: string };
  try {
    paymentScrub = await scrubPaymentOrderAdContext();
  } catch (error) {
    console.error('[AdConversionOutbox] payment ad context scrub failed', {
      error: safeAdErrorMessage(error),
    });
    paymentScrub = { error: 'payment_scrub_failed' };
  }
  return { fanOut, delivery, paymentScrub };
}

export async function drainDurableOutboxes() {
  const [generation, analytics, ads] = await Promise.all([
    publishGenerations(),
    deliverAnalytics(),
    drainAdConversions(),
  ]);
  return { generation, analytics, ads };
}

export function normalizeAnalyticsConsent(
  consent: AnalyticsConsent | null,
): AnalyticsConsent | null {
  return consent?.analyticsStorage === 'granted' ? consent : null;
}
