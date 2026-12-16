import { and, eq, lte, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { authors, directOrders, directPrintCheckouts } from '@/db/schema';
import { DirectPaymentError } from '@/lib/direct-payments/flags';
import { directPaymentLogger } from '@/lib/direct-payments/http';
import { printSnapshotSchema, recoverPrintCheckout, startPrintCheckout } from './checkout';
import { PrintError } from './contracts';

// A short lease bounds duplicate webhook work. The payment lock and Admin's
// printRequestId remain authoritative if a browser or another worker races us.
export async function fulfillPaidPrint(orderId: string) {
  try {
    const [job] = await db
      .update(directPrintCheckouts)
      .set({ nextAttemptAt: sql`now() + interval '5 minutes'` })
      .where(
        and(
          eq(directPrintCheckouts.orderId, orderId),
          lte(directPrintCheckouts.nextAttemptAt, sql`now()`),
        ),
      )
      .returning();
    if (!job) return true;
    const [row] = await db
      .select({
        order: directOrders,
        author: {
          authorId: authors.authorId,
          displayName: authors.displayName,
          email: authors.email,
          preferredLocale: authors.preferredLocale,
        },
      })
      .from(directOrders)
      .innerJoin(authors, eq(authors.authorId, directOrders.authorId))
      .where(and(eq(directOrders.id, orderId), eq(directOrders.product, 'print')));
    if (!row) throw new DirectPaymentError('direct_order_not_found');
    const { order, author } = row;
    if (order.status === 'pending_payment') return true;
    if (order.status === 'consumed' || order.status === 'ready') {
      if (
        !order.capturedAt ||
        !order.stripeCents ||
        order.refundedCents ||
        order.balanceConvertedCents
      )
        throw new DirectPaymentError('payment_review_required');
      const result =
        order.status === 'consumed'
          ? await recoverPrintCheckout({ directOrderId: orderId }, author.authorId)
          : await startPrintCheckout(
              {
                ...printSnapshotSchema.parse(job.snapshot).selection,
                directOrderId: orderId,
                intentId: order.requestKey,
              },
              author,
            );
      directPaymentLogger.info('paid_print_confirmed', {
        orderId,
        printRequestId: result.request.id,
        ticketId: result.fulfillment.ticketId,
      });
    }
    await db.delete(directPrintCheckouts).where(eq(directPrintCheckouts.orderId, orderId));
    return true;
  } catch (error) {
    directPaymentLogger.error('paid_print_fulfillment_retry', {
      orderId,
      code:
        error instanceof PrintError || error instanceof DirectPaymentError
          ? error.code
          : 'unexpected_error',
    });
    return false;
  }
}

export async function reconcilePaidPrints() {
  const jobs = await db
    .select({ orderId: directPrintCheckouts.orderId })
    .from(directPrintCheckouts)
    .innerJoin(directOrders, eq(directOrders.id, directPrintCheckouts.orderId))
    .where(
      and(
        ne(directOrders.status, 'pending_payment'),
        lte(directPrintCheckouts.nextAttemptAt, sql`now()`),
      ),
    )
    .orderBy(directPrintCheckouts.nextAttemptAt)
    .limit(10);
  let failures = 0;
  for (const job of jobs) if (!(await fulfillPaidPrint(job.orderId))) failures++;
  return { scanned: jobs.length, failures };
}
