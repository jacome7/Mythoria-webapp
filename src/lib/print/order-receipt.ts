import { and, asc, eq, lte } from 'drizzle-orm';
import { z } from 'zod';
import { getEnvironmentConfig } from '@/config/environment';
import { db } from '@/db';
import { printFulfillments, printRequests } from '@/db/schema';
import { readPrintCancellation } from './cancellation-state';
import {
  emailVariablesSchema,
  printReceiptPolicySchema,
  readDirectPrintOrderId,
  readPrintDeliveryPriority,
  readChristmasDeliveryBy,
} from './contracts';

const recipientAndReceipt = emailVariablesSchema.pick({
  email: true,
  name: true,
  language: true,
  OrderNumber: true,
  storyTitle: true,
  numberOfCopies: true,
  CreditCost: true,
  PaidAmountCents: true,
});

export function printEmailPaymentAmounts(
  printingOptions: unknown,
  amount: Pick<z.infer<typeof recipientAndReceipt>, 'CreditCost' | 'PaidAmountCents'>,
) {
  if (readDirectPrintOrderId(printingOptions) && amount.PaidAmountCents === undefined) {
    throw new Error('direct_print_email_amount_unavailable');
  }
  return amount.PaidAmountCents === undefined
    ? { CreditCost: amount.CreditCost }
    : {
        PaidAmountCents: amount.PaidAmountCents,
        ChristmasDeliveryBy: readChristmasDeliveryBy(printingOptions),
      };
}

export async function sendDuePrintReceipt(printRequestId: string) {
  const now = new Date();
  const retryAt = new Date(now.getTime() + 5 * 60_000);
  const [claim] = await db
    .update(printFulfillments)
    .set({ receiptNextAttemptAt: retryAt })
    .where(
      and(
        eq(printFulfillments.printRequestId, printRequestId),
        lte(printFulfillments.receiptNextAttemptAt, now),
      ),
    )
    .returning({ variables: printFulfillments.emailVariables });
  if (!claim) return;
  const [order] = await db
    .select({ options: printRequests.printingOptions })
    .from(printRequests)
    .where(eq(printRequests.id, printRequestId));
  const { cancellation } = readPrintCancellation(order?.options);
  const recipientSchema = recipientAndReceipt.pick({ email: true, name: true, language: true });
  const recipient = recipientSchema.parse(claim.variables);
  const endpoint = cancellation ? 'print-order-cancelled' : 'print-order-received';
  const payload = cancellation
    ? { printRequestId, recipient }
    : {
        printRequestId,
        ...z.object({ receiptPolicy: printReceiptPolicySchema }).parse(order?.options)
          .receiptPolicy,
        ...readPrintDeliveryPriority(order?.options),
        recipient,
        variables: {
          ...recipientAndReceipt
            .pick({ OrderNumber: true, storyTitle: true, numberOfCopies: true })
            .parse(claim.variables),
          ...printEmailPaymentAmounts(
            order?.options,
            recipientAndReceipt
              .pick({ CreditCost: true, PaidAmountCents: true })
              .parse(claim.variables),
          ),
        },
      };
  const { notification } = getEnvironmentConfig();
  const response = await fetch(new URL(`/email/${endpoint}`, notification.engineUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': notification.apiKey },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45_000),
  });
  const body: unknown = await response.json().catch(() => null);
  const sent =
    response.status === 200 &&
    z
      .object({
        success: z.literal(true),
        data: z.object({ deliveryStatus: z.literal('sent') }),
      })
      .safeParse(body).success;
  const exhausted =
    response.status === 503 &&
    z
      .object({
        data: z.object({ deliveryStatus: z.literal('failed'), retryExhausted: z.literal(true) }),
      })
      .safeParse(body).success;
  if (!sent && !exhausted) {
    throw new Error('print_receipt_delivery_unconfirmed');
  }
  if (exhausted) {
    console.warn('[PrintOrder] Order receipt needs mail delivery review', { printRequestId });
  }
  await db
    .update(printFulfillments)
    .set({ receiptNextAttemptAt: exhausted ? new Date(Date.now() + 24 * 60 * 60_000) : null })
    .where(
      and(
        eq(printFulfillments.printRequestId, printRequestId),
        eq(printFulfillments.receiptNextAttemptAt, retryAt),
      ),
    );
}

export async function processDuePrintReceipts() {
  const orders = await db
    .select({ id: printFulfillments.printRequestId })
    .from(printFulfillments)
    .where(lte(printFulfillments.receiptNextAttemptAt, new Date()))
    .orderBy(asc(printFulfillments.receiptNextAttemptAt))
    .limit(10);
  const results = await Promise.allSettled(orders.map(({ id }) => sendDuePrintReceipt(id)));
  return {
    scanned: results.length,
    deferred: results.filter((result) => result.status === 'rejected').length,
  };
}
