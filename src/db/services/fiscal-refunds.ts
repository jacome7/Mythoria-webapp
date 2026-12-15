import { and, eq, inArray, sql } from 'drizzle-orm';

import type { db } from '@/db';
import {
  fiscalDocumentEvents,
  fiscalDocuments,
  paymentOrders,
  type FiscalDocument,
} from '@/db/schema';

type FiscalTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
const settledRefundEvent = 'stripe_refund_settled';
const ambiguousRefundMessage =
  'Stripe refund settled while the KeyInvoice insert outcome was unknown. Reconcile the original invoice before making a fiscal correction.';

export function canDownloadFiscalPdf(status: FiscalDocument['status'] | null) {
  return (
    status === 'issued' || status === 'credit_note_required' || status === 'credit_note_issued'
  );
}

// Serialize refund recording with the decision to begin or finalize fiscal issuance.
export async function lockFiscalPayment(tx: FiscalTransaction, orderId: string) {
  const [payment] = await tx
    .select({ amount: paymentOrders.amount })
    .from(paymentOrders)
    .where(eq(paymentOrders.orderId, orderId))
    .for('no key update');
  return payment;
}

export async function hasSettledFiscalRefund(tx: FiscalTransaction, orderId: string) {
  const [event] = await tx
    .select({ id: fiscalDocumentEvents.id })
    .from(fiscalDocumentEvents)
    .where(
      and(
        eq(fiscalDocumentEvents.orderId, orderId),
        inArray(fiscalDocumentEvents.eventType, [settledRefundEvent, 'refund_completed']),
      ),
    )
    .limit(1);
  return Boolean(event);
}

export function fiscalRefundReviewValues(phase: 'before_insert' | 'issued') {
  return {
    status: 'credit_note_required' as const,
    lastError:
      phase === 'before_insert'
        ? 'Stripe refund settled before invoice issuance. Review fiscal treatment manually.'
        : 'Stripe refund settled. Review the original invoice and issue the appropriate credit note manually.',
    nextRetryAt: null,
    updatedAt: new Date(),
  };
}

export async function flagFiscalRefund(
  tx: FiscalTransaction,
  document: FiscalDocument,
  reopen: boolean,
) {
  if (
    // A known remote number allows the issuer to finish PDF/AT recovery without
    // inserting a second invoice. Finalization checks the durable refund again.
    (document.docNum && ['pending', 'failed', 'issuing'].includes(document.status)) ||
    document.status === 'voided' ||
    (document.status === 'credit_note_issued' && !reopen) ||
    document.status === 'credit_note_required'
  ) {
    return document;
  }
  const [insertRequest] = await tx
    .select({ id: fiscalDocumentEvents.id })
    .from(fiscalDocumentEvents)
    .where(
      and(
        eq(fiscalDocumentEvents.fiscalDocumentId, document.id),
        eq(fiscalDocumentEvents.eventType, 'insert_document_requested'),
      ),
    )
    .limit(1);

  // An in-flight issuer or manual recovery owns this record until its outcome is known.
  if (
    (document.status === 'issuing' && insertRequest) ||
    document.recoveryState === 'reserved' ||
    document.recoveryState === 'submitted'
  ) {
    return document;
  }
  // Preserve the recovery path for an ambiguous KeyInvoice response.
  const ambiguous = insertRequest && !document.docNum;
  if (ambiguous && document.lastError === ambiguousRefundMessage) return document;
  const values = ambiguous
    ? { lastError: ambiguousRefundMessage, updatedAt: new Date() }
    : fiscalRefundReviewValues(document.docNum || document.issuedAt ? 'issued' : 'before_insert');
  const [updated] = await tx
    .update(fiscalDocuments)
    .set(values)
    .where(eq(fiscalDocuments.id, document.id))
    .returning();
  return updated;
}

export async function recordSettledFiscalRefund(
  tx: FiscalTransaction,
  input: { orderId: string; chargeId: string; amountRefundedCents: number },
) {
  const { orderId, chargeId, amountRefundedCents } = input;
  if (!Number.isSafeInteger(amountRefundedCents) || amountRefundedCents <= 0) return;
  const payment = await lockFiscalPayment(tx, orderId);
  if (!payment || amountRefundedCents > payment.amount) return;

  // Stripe can report the same cumulative refund through multiple webhook and reconciliation paths.
  const [previous] = await tx
    .select({ id: fiscalDocumentEvents.id })
    .from(fiscalDocumentEvents)
    .where(
      and(
        eq(fiscalDocumentEvents.orderId, orderId),
        inArray(fiscalDocumentEvents.eventType, [settledRefundEvent, 'refund_completed']),
        // Earlier webhook handlers stored the full Stripe charge inside the event.
        sql`coalesce(${fiscalDocumentEvents.responsePayload}->>'chargeId',
            ${fiscalDocumentEvents.responsePayload}#>>'{charge,id}') = ${chargeId}`,
        sql`coalesce(${fiscalDocumentEvents.responsePayload}->'amountRefundedCents',
            ${fiscalDocumentEvents.responsePayload}#>'{charge,amount_refunded}') >= to_jsonb(${amountRefundedCents}::integer)`,
      ),
    )
    .limit(1);
  const [document] = await tx
    .select()
    .from(fiscalDocuments)
    .where(eq(fiscalDocuments.orderId, orderId))
    .for('update');
  if (!previous) {
    await tx.insert(fiscalDocumentEvents).values({
      fiscalDocumentId: document?.id ?? null,
      orderId,
      eventType: settledRefundEvent,
      responsePayload: { provider: 'stripe', chargeId, amountRefundedCents },
    });
  }
  if (document) await flagFiscalRefund(tx, document, !previous);
}
