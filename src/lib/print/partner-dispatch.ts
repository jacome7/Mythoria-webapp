import { z } from 'zod';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { printFulfillments, printRequests } from '@/db/schema';
import { getEnvironmentConfig } from '@/config/environment';
import { PrintError } from './contracts';
import { getPrintSettings } from './checkout';
import { getPrintProofReview } from './proof-review';
import { reviewedProof } from './proof-validation';
import {
  activePrinter,
  assignmentOf,
  printTitle,
  printerEmailDefaults,
  printerMessage,
  printerDraft,
  type PrinterDraft,
} from './printer-message';
import {
  editableUpdate,
  finalizeManualPrint,
  isAdminOrder,
  isStaffProof,
  proofLinks,
  readOrder,
  requirePaidProofReview,
  requiresGround,
  reserveManualPrint,
  views,
  type Order,
} from './fulfillment';
import { hasPurchaserPrintPayment } from './purchaser-orders';
import { readPrintCancellation } from './cancellation-state';

function assertLocal(order: Order) {
  const row = order.fulfillment;
  if (
    order.request.status !== 'requested' ||
    !row.ticketId ||
    row.provider !== 'manual' ||
    requiresGround(order) ||
    row.vendor ||
    row.luluExternalId ||
    readPrintCancellation(order.request.printingOptions).cancellationRequestedAt
  )
    throw new PrintError('printer_locked', 'This order is not available for local printing.');
}
export async function assignPrinter(order: Order, id: string, version: number) {
  assertLocal(order);
  const row = order.fulfillment;
  if (
    row.proofVersion !== version ||
    !['pending', 'preparing', 'held', 'manual_review', 'proof_ready'].includes(row.status)
  )
    throw new PrintError('printer_locked', 'Refresh the order before selecting a printer.');
  return editableUpdate(
    order,
    { printerAssignment: await activePrinter(id) },
    undefined,
    row.leaseId ?? undefined,
  );
}
async function compose(order: Order, draft: PrinterDraft, automatic = false) {
  assertLocal(order);
  const proof = reviewedProof(order.fulfillment);
  const selected = assignmentOf(order);
  if (!proof?.qaPassed || !selected)
    throw new PrintError('preview_unavailable', 'Save a printer and prepare both PDFs first.');
  const partner = await activePrinter(selected.id);
  if (partner.email !== selected.email || partner.name !== selected.name)
    throw new PrintError('printer_changed', 'Save the updated printer and review the new preview.');
  const staff = isStaffProof(order);
  if (automatic) {
    const defaults = printerEmailDefaults(order, proof, partner, staff);
    draft = {
      ...draft,
      deliveryMethod: defaults.deliveryMethod,
      bodyText: defaults[defaults.deliveryMethod],
    };
  }
  return { proof, partner, message: printerMessage(order, proof, draft, staff) };
}
export async function previewPrinter(order: Order, draft: PrinterDraft) {
  const { proof, message } = await compose(order, draft);
  const links = message.links ? await proofLinks(order, proof, 20 * 60000) : null;
  return {
    ...message,
    ...(links ? { downloadLinks: { interior: links[0], cover: links[1] } } : {}),
  };
}
async function checkTicket(order: Order, signal = AbortSignal.timeout(10000)) {
  const { admin } = getEnvironmentConfig();
  const response = await fetch(new URL('/api/tickets/print-dispatch-eligibility', admin.apiUrl), {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', 'x-api-key': admin.apiKey },
    body: JSON.stringify({
      ticketId: order.fulfillment.ticketId,
      printRequestId: order.request.id,
    }),
    signal,
  });
  if (!response.ok)
    throw new PrintError(
      'ticket_check_unavailable',
      'Could not verify the printer backlog. Try again.',
      503,
    );
  if ((await response.json())?.eligible !== true)
    throw new PrintError('ticket_inactive', 'Verify the linked print ticket before dispatch.');
}
async function notify(payload: object, eventId?: string, retire = false) {
  const { notification } = getEnvironmentConfig();
  const response = await fetch(
    new URL(
      '/email/admin-print-request' + (eventId ? '' : retire ? '/retire' : '/status'),
      notification.engineUrl,
    ),
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'x-api-key': notification.apiKey,
        ...(eventId ? { 'Idempotency-Key': 'manual-print:' + eventId } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    },
  );
  if (!response.ok)
    throw new PrintError(
      'printer_delivery_unavailable',
      'Printer email delivery could not be verified.',
    );
  const result = await response.json();
  return z
    .enum(['sent', 'failed', 'missing', 'uncertain', 'pending', 'sending'])
    .parse(eventId ? result?.data?.deliveryStatus : result?.deliveryStatus);
}
type Approval = { previewId: string; checkedInbox: true; actor: string; urgentReason?: string };
export async function sendPrinter(order: Order, draft: PrinterDraft, approval?: Approval) {
  const { partner, message } = await compose(order, draft, !approval);
  if (approval) {
    if (!approval.checkedInbox || message.previewId !== approval.previewId)
      throw new PrintError('stale_preview', 'Review a fresh printer email preview.');
  } else {
    if (isAdminOrder(order) || manualRetryOnly(order))
      throw new PrintError('manual_required', 'Manual dispatch is required.');
    await checkTicket(order);
  }
  const reservation = await reserveManualPrint(
    order,
    {
      partnerId: partner.id,
      proofVersion: draft.proofVersion,
      checkedInbox: !!approval,
      automatic: !approval,
      recipient: partner.email,
      previewId: message.previewId,
      urgentReason: approval?.urgentReason,
    },
    approval?.actor ?? 'system:partner-dispatch',
  );
  let outcome: 'sent' | 'uncertain' = 'uncertain';
  try {
    const result = await notify(
      {
        toEmail: partner.email,
        subject: message.subject,
        bodyText: message.bodyText,
        coverPdfUri: reservation.coverUri,
        interiorPdfUri: reservation.interiorUri,
        proofFiles: reservation.proofFiles,
        downloadLinks: reservation.downloadLinks,
      },
      reservation.reservationId,
    );
    if (result === 'sent') outcome = 'sent';
  } catch {
    /* A reserved attempt is never replayed on an ambiguous response. */
  }
  return finalizeManualPrint(await readOrder(order.request.id), reservation.reservationId, outcome);
}
function manualRetryOnly(order: Order) {
  const history = order.fulfillment.partnerDispatchHistory;
  return Array.isArray(history) && history.length > 0;
}
export async function verifyPrinter(
  order: Order,
  actor: string,
  expectedReservationId: string,
  retry?: { reason: string; verifiedNotSent: true },
) {
  const row = order.fulfillment;
  if (!['manual_dispatching', 'manual_uncertain'].includes(row.status))
    throw new PrintError('printer_locked', 'There is no uncertain send to verify.');
  const reservation = z
    .object({
      reservationId: z.uuid(),
      partnerId: z.uuid(),
      recipient: z.email().optional(),
      reservedAt: z.iso.datetime().optional(),
    })
    .parse(row.vendor);
  if (expectedReservationId !== reservation.reservationId)
    throw new PrintError('stale_reservation', 'Refresh the delivery record before verification.');
  // Older attempts have no pinned address. Only the original ledger event can identify it.
  const lookup = { reservationId: reservation.reservationId, toEmail: reservation.recipient };
  const status = await notify(lookup);
  if (!reservation.recipient && status === 'missing')
    throw new PrintError(
      'legacy_recipient_unknown',
      'The original delivery record could not be identified. Reconcile this reservation before retrying.',
    );
  if (status === 'sent') return finalizeManualPrint(order, reservation.reservationId, 'sent');
  if (
    status === 'sending' ||
    Date.now() -
      (reservation.reservedAt ? Date.parse(reservation.reservedAt) : row.updatedAt.getTime()) <
      5 * 60000
  )
    throw new PrintError(
      'delivery_pending',
      'Wait for the current printer delivery attempt to complete.',
    );
  if (!retry) return finalizeManualPrint(order, reservation.reservationId, 'uncertain');
  if (!retry.verifiedNotSent || !retry.reason.trim() || row.status !== 'manual_uncertain')
    throw new PrintError(
      'verification_required',
      'First verify the previous attempt and document confirmed non-delivery.',
    );
  const retired = await notify(lookup, undefined, true);
  if (retired === 'sent') return finalizeManualPrint(order, reservation.reservationId, 'sent');
  if (retired === 'sending' || retired === 'pending' || retired === 'missing')
    throw new PrintError(
      'delivery_pending',
      'Wait for the current printer delivery attempt to complete.',
    );
  const record = {
    reservation: row.vendor,
    actor,
    reason: retry.reason,
    verifiedAt: new Date().toISOString(),
    status,
  };
  return editableUpdate(order, {
    status: 'proof_ready',
    vendor: null,
    approvedBy: null,
    approvedAt: null,
    lastError: null,
    partnerDispatchHistory: [
      ...(Array.isArray(row.partnerDispatchHistory) ? row.partnerDispatchHistory : []),
      record,
    ],
  });
}
async function candidates(id?: string) {
  return views()
    .where(
      and(
        eq(printFulfillments.provider, 'manual'),
        eq(printFulfillments.status, 'proof_ready'),
        eq(printRequests.status, 'requested'),
        isNotNull(printFulfillments.ticketId),
        isNotNull(printFulfillments.printerAssignment),
        isNull(printFulfillments.vendor),
        isNull(printFulfillments.holdReason),
        isNull(printFulfillments.leaseId),
        id ? eq(printFulfillments.printRequestId, id) : undefined,
      ),
    )
    .orderBy(printFulfillments.updatedAt);
}
async function eligible(order: Order) {
  const row = order.fulfillment;
  const proof = reviewedProof(row);
  if (
    !proof?.qaPassed ||
    isAdminOrder(order) ||
    manualRetryOnly(order) ||
    !['approved', 'window_ended'].includes(getPrintProofReview(row).status)
  )
    return false;
  try {
    assertLocal(order);
    requirePaidProofReview(order, proof);
    const partner = assignmentOf(order);
    if (!partner) return false;
    const active = await activePrinter(partner.id);
    return (
      active.email === partner.email &&
      active.name === partner.name &&
      (await hasPurchaserPrintPayment(row.authorId, order.request.id))
    );
  } catch (error) {
    if (error instanceof PrintError) return false;
    throw error;
  }
}
export async function eligiblePartnerCount() {
  let count = 0;
  const signal = AbortSignal.timeout(8000);
  const orders = await candidates();
  for (let i = 0; i < orders.length; i += 6) {
    const ready = await Promise.all(
      orders.slice(i, i + 6).map(async (order) => {
        if (!(await eligible(order))) return false;
        try {
          await checkTicket(order, signal);
          return true;
        } catch (error) {
          if (error instanceof PrintError && error.code === 'ticket_inactive') return false;
          throw error;
        }
      }),
    );
    count += ready.filter(Boolean).length;
  }
  return count;
}
export async function releaseDuePartners(id?: string) {
  if (!(await getPrintSettings()).automaticPartnerRelease) return [];
  const results = [];
  for (const order of await candidates(id)) {
    if (!(await eligible(order))) continue;
    try {
      await sendPrinter(
        order,
        printerDraft.parse({
          proofVersion: order.fulfillment.proofVersion,
          subject: ('Livro para impressão — ' + printTitle(order))
            .replace(/[\r\n]+/g, ' ')
            .slice(0, 200),
          bodyText: '',
        }),
      );
      results.push(true);
    } catch {
      // Rotate deferred orders so one closed ticket cannot starve the backlog.
      await editableUpdate(order, {
        lastError:
          'Automatic printer dispatch deferred. Verify the ticket, recipient and delivery checks.',
      }).catch(() => undefined);
      results.push(false);
    }
    if (results.length >= 3) break;
  }
  return results;
}
