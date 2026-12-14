import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { directOrders, printFulfillments, printRequests } from '@/db/schema';

export const directPrintRequestMatch = and(
  eq(directOrders.product, 'print'),
  eq(printRequests.id, directOrders.actionId),
  eq(printRequests.authorId, directOrders.authorId),
  eq(printRequests.storyId, directOrders.targetId),
  sql`${printRequests.printingOptions}->>'directOrderId' = ${directOrders.id}::text`,
  sql`${printRequests.printingOptions}->>'staffProofRevision' is null`,
  sql`${printRequests.printingOptions}->>'adminPrintOrder' is null`,
);

export const directPrintFulfillmentMatch = and(
  eq(printFulfillments.printRequestId, printRequests.id),
  eq(printFulfillments.authorId, printRequests.authorId),
);

export function readDirectPrintCheckout(
  reader: Pick<typeof db, 'select'>,
  authorId: string,
  directOrderId: string,
) {
  return reader
    .select({ fulfillment: printFulfillments, request: printRequests })
    .from(directOrders)
    .innerJoin(printRequests, directPrintRequestMatch)
    .innerJoin(printFulfillments, directPrintFulfillmentMatch)
    .where(
      and(
        eq(directOrders.id, directOrderId),
        eq(directOrders.authorId, authorId),
        eq(directOrders.status, 'consumed'),
      ),
    );
}
