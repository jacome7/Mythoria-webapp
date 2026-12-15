import { awaitingDirectRestoration } from './orders';
import { lateFailureCandidates } from './review';
import { printFulfillments, paymentReviews, fiscalDocuments, referralOutbox } from '@/db/schema';
import { and, eq, sql } from 'drizzle-orm';
import {
  authors,
  directEditJobs,
  directOrders,
  directOrderRefunds,
  paymentOrders,
  printRequests,
  productGenerationRequests,
  stories,
  storyGenerationRequests,
} from '@/db/schema';
import { applyWalletEntry, lockDirectAuthor, type DirectTransaction } from './entitlements';
import { DirectPaymentError } from './flags';
import { z } from 'zod';

export const closureConsent = z
  .object({
    expectedUserId: z.string().min(1),
    expectedBalanceCents: z.number().int().nonnegative(),
    confirmForfeit: z.literal(true),
  })
  .strict();

// A Clerk webhook has no balance consent. Use the same wallet lock as checkout,
// grants and self-service closure, then verify the identity again after any wait.
export async function holdExternalClosure(tx: DirectTransaction, userId: string) {
  const [subject] = await tx
    .select({ id: authors.authorId })
    .from(authors)
    .where(eq(authors.clerkUserId, userId));
  if (!subject) return;
  await lockDirectAuthor(tx, subject.id);
  const [current] = await tx
    .select({ id: authors.authorId })
    .from(authors)
    .where(and(eq(authors.authorId, subject.id), eq(authors.clerkUserId, userId)))
    .for('update');
  if (!current) return;
  await tx
    .insert(paymentReviews)
    .values({
      key: 'clerk-closure:' + current.id,
      authorId: current.id,
      reason: 'external_closure_review',
    })
    .onConflictDoNothing();
}

// Called at the start of the anonymization transaction, before removing any data.
export async function settleAccountClosure(
  tx: DirectTransaction,
  authorId: string,
  userId: string,
  expected: number,
) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${authorId}))`);
  const wallet = await lockDirectAuthor(tx, authorId);
  const [subject] = await tx
    .select({ closed: authors.accountClosedAt })
    .from(authors)
    .where(and(eq(authors.authorId, authorId), eq(authors.clerkUserId, userId)))
    .for('update');
  if (!subject || subject.closed) throw new DirectPaymentError('account_unavailable');
  if (wallet.balanceCents !== expected) throw new DirectPaymentError('balance_changed');
  // Public stories can have another purchaser. Serialize deletion with their reservation,
  // then check in a fresh statement so we also see orders committed while waiting.
  await tx
    .select({ id: stories.storyId })
    .from(stories)
    .where(eq(stories.authorId, authorId))
    .for('update');
  const ownedStories = sql`select story_id from ${stories} where author_id=${authorId}`;
  const pending = await tx.execute(sql`
 select 1 where
 exists(select 1 from ${directOrders} where (author_id=${authorId} or target_id in (${ownedStories})) and (status in ('pending_payment','ready') or ${awaitingDirectRestoration()}))
 or exists(select 1 from ${paymentReviews} where author_id=${authorId} and resolved_at is null)
 or exists(${lateFailureCandidates()} select 1 from failures, opening where author_id=${authorId} and terminal_at>=at_time and credits_spent>0 and not exists(select 1 from ${paymentReviews} where key=scope||'_generation:'||run_id::text))
 or exists(select 1 from ${paymentOrders} where author_id=${authorId} and status in ('pending','processing'))
 or exists(select 1 from ${paymentOrders} p join ${referralOutbox} q on q.dedupe_key='payment-fiscal:'||p.order_id::text where p.author_id=${authorId} and q.completed_at is null)
 or exists(select 1 from ${paymentOrders} p join ${fiscalDocuments} f on f.order_id=p.order_id where p.author_id=${authorId} and f.status in ('pending','issuing','failed','credit_note_required'))
 or exists(select 1 from ${directOrderRefunds} r join ${directOrders} o on o.id=r.order_id where o.author_id=${authorId} and r.status in ('pending','requires_action'))
 or exists(select 1 from ${directEditJobs} where author_id=${authorId} and status='pending')
 or exists(select 1 from ${printFulfillments} where author_id=${authorId} and receipt_next_attempt_at is not null)
 or exists(select 1 from ${printRequests} where (author_id=${authorId} or story_id in (${ownedStories})) and status not in ('delivered','cancelled'))
 or exists(select 1 from ${productGenerationRequests} where (author_id=${authorId} or story_id in (${ownedStories})) and (status in ('pending','queued','running') or delivery_status in ('pending','unknown')))
 or exists(select 1 from ${storyGenerationRequests} where author_id=${authorId} and terminal_at is null and status in ('queued','retrying','publishing','published','running','delivery_failed'))`);
  if (pending.rowCount) throw new DirectPaymentError('pending_activity');
  if (expected > 0)
    await applyWalletEntry(tx, {
      authorId,
      kind: 'forfeit',
      amountCents: -expected,
      idempotencyKey: 'account-closure:' + authorId,
    });
}

// Keep only reconciliation evidence. Never copy billing addresses, contact data or ad identifiers.
export function financialEvidence(value: unknown) {
  const data = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const keys = [
    'provider',
    'stripeEventId',
    'orderTotals',
    'directProduct',
    'paymentMethod',
    'checkoutSessionId',
    'paymentIntentId',
    'paymentStatus',
    'paymentMethodType',
    'livemode',
    'feeCurrency',
    'feeCents',
    'currency',
    'totalDetails',
    'amountTotal',
    'amountSubtotal',
    'taxSnapshot',
    'country',
    'invoiceId',
    'refundId',
    'recordType',
    'occurredAt',
    'netCents',
    'taxCents',
    'shippingCents',
    'refundStatus',
    'refundCents',
    'walletCents',
    'amount',
    'amountCents',
    'status',
    'id',
    'type',
    'chargeId',
    'payment_intent',
    'amount_refunded',
    'created',
  ];
  const keep = (source: Record<string, unknown>) =>
    Object.fromEntries(
      keys
        .filter((k) => k in source)
        .map((k) => {
          const field = source[k];
          if (
            field &&
            typeof field === 'object' &&
            !['orderTotals', 'taxSnapshot', 'totalDetails'].includes(k)
          ) {
            const id = (field as Record<string, unknown>).id;
            return [k, typeof id === 'string' ? id : null];
          }
          return [k, field];
        }),
    );
  const result = keep(data);
  if (data.direct && typeof data.direct === 'object') {
    const { product, targetId, locale, taxCode, delivery } = data.direct as Record<string, unknown>;
    result.direct = { product, targetId, locale, taxCode, delivery };
  }
  for (const key of ['stripe', 'session', 'refund', 'charge']) {
    const nested = data[key];
    if (nested && typeof nested === 'object') result[key] = keep(nested as Record<string, unknown>);
  }
  if (data.printDestination && typeof data.printDestination === 'object') {
    const { country, providerMode } = data.printDestination as Record<string, unknown>;
    result.printDestination = { country, providerMode };
  }
  const country = (
    data.stripe as { customerDetails?: { address?: { country?: string } } } | undefined
  )?.customerDetails?.address?.country;
  if (typeof country === 'string' && /^[A-Z]{2}$/.test(country))
    result.stripe = { ...(result.stripe as object), customerDetails: { address: { country } } };
  return { ...result, anonymized: true };
}
