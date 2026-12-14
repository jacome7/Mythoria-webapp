import type { NextRequest } from 'next/server';
import { and, count, eq } from 'drizzle-orm';
import { analyticsOutbox, paymentOrders } from '@/db/schema';
import { referralOutbox } from '@/db/schema/referrals';
import {
  accrueOrderCommission,
  referralLock,
  type ReferralTransaction,
} from '@/db/services/referrals';
import { buildPurchaseAnalyticsOutboxEntry } from '@/db/services/payment';
import { resolveServerAnalyticsContext } from '@/lib/analytics/server-context';
import { linkReferralFromRequest } from '@/lib/referrals/http';
import { resolveAdContextSafely } from '@/lib/openai-ads/context';
import { sanitizeAdContext } from '@/lib/openai-ads/types';
import { enqueueAdConversion } from '@/lib/openai-ads/outbox';
import { conversions } from '@/lib/openai-ads/events';
import {
  growthMeasurementEnabled,
  snapshotShareFirstPayment,
} from '@/lib/growth/measurement-server';

export async function prepareDirectCheckout(
  request: NextRequest,
  authorId: string,
  browserContext?: unknown,
) {
  await linkReferralFromRequest(request, authorId);
  const { context, consent, attributionId } = await resolveServerAnalyticsContext({
    browserContext,
    requireMatchingSession: true,
    attributionId: request.cookies.get('mythoria_attribution')?.value,
    storedConsentValue: request.cookies.get('mythoria_consent')?.value,
    authorId,
  });
  const ads = await resolveAdContextSafely({
    headers: request.headers,
    cookies: request.cookies,
    authorId,
  });
  return {
    ...(ads && { ads }),
    ...(context &&
      consent?.analyticsStorage === 'granted' && {
        analytics: {
          client_id: context.clientId,
          session_id: context.sessionId,
          analytics_storage: consent.analyticsStorage,
          ad_user_data: consent.adUserData,
          ad_personalization: consent.adPersonalization,
          primary_intent: context.primaryIntent,
          attribution_id: attributionId,
          page_location: context.pageLocation,
          page_referrer: context.pageReferrer,
          engagement_time_msec: context.engagementTimeMsec,
        },
      }),
  };
}

// Only Stripe receipts represent new cash. A gift or spending a migrated balance must never
// create a second fiscal document or a second referral commission.
export async function recordDirectPurchase(
  tx: ReferralTransaction,
  input: {
    orderId: string;
    authorId: string;
    product: string;
    paidCents: number;
    checkoutSessionId?: string | null;
    paymentIntentId?: string | null;
  },
) {
  const { orderId, authorId, paidCents, product } = input;
  if (!Number.isSafeInteger(paidCents) || paidCents <= 0) throw new Error('Invalid direct capture');
  await referralLock(tx, 'customer:' + authorId);
  const [order] = await tx
    .select()
    .from(paymentOrders)
    .where(
      and(
        eq(paymentOrders.orderId, orderId),
        eq(paymentOrders.authorId, authorId),
        eq(paymentOrders.status, 'completed'),
      ),
    );
  if (
    !order ||
    order.amount !== paidCents ||
    order.currency.toUpperCase() !== 'EUR' ||
    (order.creditBundle as { directProduct?: string })?.directProduct !== product
  )
    throw new Error('Direct capture mismatch');
  await tx
    .insert(referralOutbox)
    .values({
      kind: 'payment-fiscal-document',
      dedupeKey: 'payment-fiscal:' + orderId,
      payload: { orderId },
    })
    .onConflictDoNothing();
  await accrueOrderCommission(
    tx,
    orderId,
    order.completedAt ?? new Date(),
    paidCents,
    order.currency,
  );
  if (growthMeasurementEnabled())
    await tx
      .transaction((t) => snapshotShareFirstPayment(t, orderId))
      .catch(() => console.warn('Direct share snapshot pending'));
  const [totals] = await tx
    .select({ value: count() })
    .from(paymentOrders)
    .where(and(eq(paymentOrders.authorId, authorId), eq(paymentOrders.status, 'completed')));
  const analytics = buildPurchaseAnalyticsOutboxEntry(
    order,
    totals.value <= 1 ? 'new' : 'returning',
  );
  if (analytics) await tx.insert(analyticsOutbox).values(analytics).onConflictDoNothing();
  await tx
    .transaction(async (nested) =>
      enqueueAdConversion(nested, {
        conversion: conversions.orderCreated({
          orderId,
          amountCents: paidCents,
          currency: 'EUR',
          packageKey: 'direct_' + product,
          packageName: product,
          credits: 0,
        }),
        authorId,
        adContext: sanitizeAdContext((order.metadata as { ads?: unknown })?.ads) ?? null,
        occurredAt: order.completedAt ?? new Date(),
      }),
    )
    .catch(() => console.warn('Direct purchase measurement unavailable'));
}
