import type { NextRequest } from 'next/server';
import { and, count, eq } from 'drizzle-orm';
import { paymentOrders } from '@/db/schema';
import { referralOutbox } from '@/db/schema/referrals';
import {
  accrueOrderCommission,
  referralLock,
  type ReferralTransaction,
} from '@/db/services/referrals';
import {
  buildDirectOrderConversionInput,
  buildPurchaseAnalyticsOutboxEntry,
  enqueuePaymentAnalytics,
  snapshotOrderAnalytics,
} from '@/db/services/payment';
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
  const resolved = await resolveServerAnalyticsContext({
    browserContext,
    requireMatchingSession: true,
    attributionId: request.cookies.get('mythoria_attribution')?.value,
    storedConsentValue: request.cookies.get('mythoria_consent')?.value,
    authorId,
  }).catch(() => undefined);
  const analytics = resolved && snapshotOrderAnalytics(resolved);
  if (!analytics) {
    return { analytics_suppression: resolved?.consent ? 'session_unavailable' : 'consent_missing' };
  }
  const ads =
    analytics.ad_user_data === 'granted'
      ? await resolveAdContextSafely({ headers: request.headers, cookies: request.cookies })
      : undefined;
  return {
    ...(ads && { ads }),
    analytics,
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
  await enqueuePaymentAnalytics(tx, analytics);
  const adContext = sanitizeAdContext((order.metadata as { ads?: unknown })?.ads);
  const conversion = buildDirectOrderConversionInput(order);
  if (
    analytics?.consent?.adUserData === 'granted' &&
    adContext?.adConsent === 'granted' &&
    conversion
  ) {
    await enqueueAdConversion(tx, {
      conversion: conversions.orderCreated(conversion),
      authorId,
      adContext,
      occurredAt: order.completedAt ?? undefined,
    });
  }
}
