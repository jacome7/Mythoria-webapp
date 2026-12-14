import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  authorCreditBalances,
  creditLedger,
  directEntitlementLedger,
  directOrders,
  printFulfillments,
  printRequests,
} from '@/db/schema';
import {
  applyWalletEntry,
  lockDirectAuthor,
  type DirectTransaction,
} from '@/lib/direct-payments/entitlements';
import {
  hasOpenDirectRefund,
  lockDirectOrder,
  releaseDirectOrder,
  type DirectOrder,
} from '@/lib/direct-payments/orders';
import { DirectPaymentError } from '@/lib/direct-payments/flags';
import { reserveExternalDirectRefund } from '@/lib/direct-payments/stripe';
import { canCancelBeforeDispatch, readPrintCancellation } from './cancellation-state';
import { PrintError, readDirectPrintOrderId } from './contracts';
import { hasPurchaserPrintOrders } from './purchaser-orders';

type Order = {
  fulfillment: typeof printFulfillments.$inferSelect;
  request: typeof printRequests.$inferSelect;
};

async function lockPrintOrder(tx: DirectTransaction, printRequestId: string): Promise<Order> {
  const [fulfillment] = await tx
    .select()
    .from(printFulfillments)
    .where(eq(printFulfillments.printRequestId, printRequestId))
    .for('update');
  const [request] = await tx
    .select()
    .from(printRequests)
    .where(eq(printRequests.id, printRequestId));
  if (!fulfillment || !request)
    throw new PrintError('print_order_not_found', 'The print request was not found.', 404);
  return { request, fulfillment };
}

function assertPreDispatch({ request, fulfillment }: Order) {
  if (
    !canCancelBeforeDispatch({
      requestStatus: request.status,
      fulfillmentStatus: fulfillment.status,
      vendor: fulfillment.vendor,
      luluExternalId: fulfillment.luluExternalId,
    })
  ) {
    throw new PrintError(
      'print_cancellation_unavailable',
      'This order requires supplier follow-up before it can be cancelled.',
      409,
    );
  }
}

function nextUpdateTime({ fulfillment }: Order) {
  return new Date(Math.max(Date.now(), fulfillment.updatedAt.getTime() + 1));
}

async function updateRequest(
  tx: DirectTransaction,
  order: Order,
  at: Date,
  options: object,
  cancelled = false,
) {
  const [request] = await tx
    .update(printRequests)
    .set({
      ...(cancelled && { status: 'cancelled' as const }),
      printingOptions: sql`${printRequests.printingOptions} || ${JSON.stringify(options)}::jsonb`,
      updatedAt: at,
    })
    .where(eq(printRequests.id, order.request.id))
    .returning();
  return request;
}

export async function requestPrintCancellation(authorId: string, printRequestId: string) {
  if (!(await hasPurchaserPrintOrders(authorId, printRequestId)))
    throw new PrintError('print_order_not_found', 'The print request was not found.', 404);
  return db.transaction(async (tx) => {
    const order = await lockPrintOrder(tx, printRequestId);
    if (order.request.authorId !== authorId || order.fulfillment.authorId !== authorId)
      throw new PrintError('print_order_not_found', 'The print request was not found.', 404);
    if (order.request.status === 'cancelled') return { status: 'cancelled' as const };
    if (readPrintCancellation(order.request.printingOptions).cancellationRequestedAt)
      return { status: 'cancellation_requested' as const };
    assertPreDispatch(order);
    const at = nextUpdateTime(order);
    await tx
      .update(printFulfillments)
      .set({
        status: 'held',
        holdReason: order.fulfillment.holdReason ?? 'The purchaser requested cancellation.',
        leaseId: null,
        leaseUntil: null,
        nextAutomaticReleaseAt: null,
        updatedAt: at,
      })
      .where(eq(printFulfillments.printRequestId, printRequestId));
    await updateRequest(tx, order, at, { cancellationRequestedAt: at.toISOString() });
    return { status: 'cancellation_requested' as const };
  });
}

async function refundLegacyPrint(tx: DirectTransaction, order: Order, at: Date) {
  const { authorId, creditsSpent } = order.fulfillment;
  if (!creditsSpent) return { creditsReturned: 0, walletCentsReturned: 0 };
  const [debit] = await tx
    .select({ amount: creditLedger.amount })
    .from(creditLedger)
    .where(
      and(
        eq(creditLedger.authorId, authorId),
        eq(creditLedger.creditEventType, 'printOrder'),
        eq(creditLedger.idempotencyKey, `print_order:${order.request.id}`),
        eq(creditLedger.amount, -creditsSpent),
      ),
    );
  if (!debit) {
    throw new PrintError(
      'print_refund_unverified',
      'The original credit debit could not be verified. Reconcile this order before retrying.',
      409,
    );
  }

  const [cutover] = await tx
    .select({ id: directEntitlementLedger.authorId })
    .from(directEntitlementLedger)
    .where(
      and(
        eq(directEntitlementLedger.kind, 'grant'),
        eq(directEntitlementLedger.actionId, 'registration'),
        eq(directEntitlementLedger.product, 'legacy_migration'),
      ),
    )
    .limit(1);
  const idempotencyKey = `print_cancellation:${order.request.id}`;
  if (cutover) {
    const walletCentsReturned = creditsSpent * 100;
    await lockDirectAuthor(tx, authorId);
    await applyWalletEntry(tx, {
      authorId,
      kind: 'refund_to_balance',
      amountCents: walletCentsReturned,
      idempotencyKey,
    });
    return { creditsReturned: 0, walletCentsReturned };
  }

  await tx.insert(creditLedger).values({
    authorId,
    amount: creditsSpent,
    creditEventType: 'refund',
    storyId: order.request.storyId,
    idempotencyKey,
  });
  const [balance] = await tx
    .update(authorCreditBalances)
    .set({
      totalCredits: sql`${authorCreditBalances.totalCredits} + ${creditsSpent}`,
      lastUpdated: at,
    })
    .where(eq(authorCreditBalances.authorId, authorId))
    .returning({ authorId: authorCreditBalances.authorId });
  if (!balance)
    throw new PrintError('print_refund_unverified', 'The purchaser credit balance is missing.');
  return { creditsReturned: creditsSpent, walletCentsReturned: 0 };
}

async function refundDirectPrint(
  tx: DirectTransaction,
  order: Order,
  payment: DirectOrder | undefined,
  actor: string,
  at: Date,
) {
  if (
    !payment ||
    payment.product !== 'print' ||
    payment.actionId !== order.request.id ||
    payment.targetId !== order.request.storyId ||
    payment.authorId !== order.request.authorId ||
    !['consumed', 'refunded'].includes(payment.status) ||
    payment.balanceConvertedCents
  ) {
    throw new PrintError('print_refund_unverified', 'The print payment requires review.', 409);
  }
  if (await hasOpenDirectRefund(tx, payment.id)) {
    throw new PrintError(
      'print_refund_pending',
      'A refund is in progress. Reconcile it before cancelling this order.',
      409,
    );
  }
  if (payment.stripeCents > payment.refundedCents) {
    await reserveExternalDirectRefund(tx, payment, {
      requestKey: order.request.id,
      actorId: actor,
    });
  } else {
    await tx
      .update(directOrders)
      .set({ status: 'refunded', updatedAt: at })
      .where(eq(directOrders.id, payment.id));
  }
  await releaseDirectOrder(tx, payment);
  return { creditsReturned: 0, walletCentsReturned: payment.walletCents };
}

export async function cancelPrintBeforeDispatch(previous: Order, reason: string, actor: string) {
  const id = previous.request.id;
  const directOrderId = readDirectPrintOrderId(previous.request.printingOptions);
  return db
    .transaction(async (tx) => {
      // The cutover takes conflicting table locks before reading or copying legacy balances.
      if (!directOrderId && previous.fulfillment.creditsSpent > 0) {
        await tx.execute(
          sql`lock table credit_ledger, author_credit_balances in row exclusive mode`,
        );
      }
      // Keep payment locks ahead of fulfillment locks, as supplier release and refunds do.
      const payment = directOrderId
        ? await lockDirectOrder(tx, previous.fulfillment.authorId, directOrderId)
        : undefined;
      const order = await lockPrintOrder(tx, id);
      if (
        order.fulfillment.ticketId !== previous.fulfillment.ticketId ||
        order.fulfillment.authorId !== order.request.authorId ||
        directOrderId !== readDirectPrintOrderId(order.request.printingOptions)
      ) {
        throw new PrintError('stale_print_attempt', 'Reload the order and try again.', 409);
      }
      if (order.request.status === 'cancelled' && order.fulfillment.status === 'cancelled')
        return order;
      assertPreDispatch(order);
      const at = nextUpdateTime(order);
      const refund = directOrderId
        ? await refundDirectPrint(tx, order, payment, actor, at)
        : await refundLegacyPrint(tx, order, at);
      const notifyPurchaser = Boolean(directOrderId || order.fulfillment.creditsSpent > 0);
      const [fulfillment] = await tx
        .update(printFulfillments)
        .set({
          status: 'cancelled',
          leaseId: null,
          leaseUntil: null,
          nextAutomaticReleaseAt: null,
          receiptNextAttemptAt: notifyPurchaser ? at : null,
          updatedAt: at,
        })
        .where(eq(printFulfillments.printRequestId, id))
        .returning();
      const request = await updateRequest(
        tx,
        order,
        at,
        { cancellation: { at: at.toISOString(), actor, reason, ...refund, notifyPurchaser } },
        true,
      );
      return { request, fulfillment };
    })
    .catch((error: unknown) => {
      if (error instanceof DirectPaymentError)
        throw new PrintError(error.code, 'The print refund requires review.', error.status);
      throw error;
    });
}
