import { reconcilePaidPrints } from '@/lib/print/paid-checkout';
import { reviewLateWorkflowFailures } from '@/lib/direct-payments/review';
import { verifySchedulerRequest } from '@/lib/scheduler-auth';
import { directPaymentLogger } from '@/lib/direct-payments/http';
import { directReconciliationCandidates } from '@/lib/direct-payments/orders';
import { reconcileDirectRefunds, syncDirectStripeOrder } from '@/lib/direct-payments/stripe';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  if (!(await verifySchedulerRequest(request))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const orders = await directReconciliationCandidates();
    let statusChanges = 0;
    let failures = 0;
    for (const order of orders) {
      try {
        const updated = await syncDirectStripeOrder(order);
        if (order.status !== updated.order.status) statusChanges += 1;
      } catch (error) {
        failures += 1;
        directPaymentLogger.error('direct_order_reconciliation_failed', {
          code: error instanceof Error ? error.name : 'unknown',
          orderId: order.id,
        });
      }
    }
    const refunds = await reconcileDirectRefunds();
    const legacyReviewed = await reviewLateWorkflowFailures();
    const prints = await reconcilePaidPrints();
    return Response.json(
      { scanned: orders.length, statusChanges, failures, refunds, legacyReviewed, prints },
      { status: failures || prints.failures || refunds.failures ? 503 : 200 },
    );
  } catch (error) {
    directPaymentLogger.error('direct_reconciliation_failed', {
      type: error instanceof Error ? error.name : 'unknown',
    });
    return Response.json({ error: 'direct_reconciliation_failed' }, { status: 503 });
  }
}
