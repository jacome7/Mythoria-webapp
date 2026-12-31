import { and, desc, eq, gt, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import {
  creditLedger,
  directOrders,
  directOrderRefunds,
  printFulfillmentSettings,
  printFulfillments,
  printRequests,
} from '@/db/schema';
import { APP_BASE_URL } from '@/lib/mcp/app-links';
import { normalizeLocale } from '@/utils/locale-utils';
import { canCancelBeforeDispatch, readPrintCancellation } from './cancellation-state';
import {
  bindingSchema,
  printReceiptPolicySchema,
  providerSchema,
  quoteSchema,
  readPrintDeliveryPriority,
  readChristmasDeliveryBy,
  shippingSchema,
} from './contracts';
import { printOrderNumber, printOrderPath } from './order-links';
import { readSquareEdition } from './premium-edition';
import { assetFile, signedProofLink } from './proof';
import { getPrintProofReview, proofReviewIdentity, readProofReview } from './proof-review';
import { isReadyLuluProof, reviewedProof } from './proof-validation';

const directPrintOrderMatch = sql`${directOrders.id}::text = ${printRequests.printingOptions}->>'directOrderId'
    and ${directOrders.authorId} = ${printFulfillments.authorId}
    and ${directOrders.targetId} = ${printRequests.storyId}
    and ${directOrders.actionId} = ${printRequests.id}
    and ${directOrders.product} = 'print'`;
const openPrintRefund = sql`exists (
  select 1 from ${directOrderRefunds}
  where ${directOrderRefunds.orderId} = ${directOrders.id}
    and ${directOrderRefunds.status} in ('pending','requires_action')
)`;

const orderFields = {
  id: printRequests.id,
  storyId: printRequests.storyId,
  requestStatus: printRequests.status,
  requestedAt: printRequests.requestedAt,
  requestUpdatedAt: printRequests.updatedAt,
  isSquare: sql<boolean>`${printRequests.printingOptions} ? 'premiumEdition'`,
  fulfillmentStatus: printFulfillments.status,
  fulfillmentUpdatedAt: printFulfillments.updatedAt,
  binding: printFulfillments.binding,
  copies: printFulfillments.copies,
  creditsSpent: printFulfillments.creditsSpent,
  paidCents: sql<number | null>`(
    select ${directOrders.priceCents} from ${directOrders} where ${directPrintOrderMatch}
  )`,
  title: sql<string | null>`${printFulfillments.emailVariables}->>'storyTitle'`,
  printingOptions: printRequests.printingOptions,
  proofVersion: printFulfillments.proofVersion,
  proof: printFulfillments.proof,
  layoutReviews: printFulfillments.layoutReviews,
  proofSentAt: printFulfillments.proofSentAt,
  runId: printFulfillments.runId,
  provider: printFulfillments.provider,
  quote: printFulfillments.quote,
};
const detailFields = {
  ...orderFields,
  shippingSnapshot: printFulfillments.shippingSnapshot,
  vendor: printFulfillments.vendor,
  luluExternalId: printFulfillments.luluExternalId,
  externalRefund: sql<{ paid: number; refunded: number; pending: boolean } | null>`(
    select jsonb_build_object(
      'paid', ${directOrders.stripeCents},
      'refunded', ${directOrders.refundedCents},
      'pending', ${openPrintRefund}
    ) from ${directOrders} where ${directPrintOrderMatch}
  )`,
  proofReviews: printFulfillments.proofReviews,
  holdReason: printFulfillments.holdReason,
  leaseId: printFulfillments.leaseId,
  nextAutomaticReleaseAt: printFulfillments.nextAutomaticReleaseAt,
  automaticPartnerEnabled: sql<boolean>`coalesce((
    select ${printFulfillmentSettings.automaticPartnerRelease}
    from ${printFulfillmentSettings} where ${printFulfillmentSettings.id}='global'
  ),false) and ${printFulfillments.printerAssignment} is not null and ${printFulfillments.partnerDispatchHistory}='[]'::jsonb`,
  automaticReleaseEnabled: sql<boolean>`coalesce((
    select ${printFulfillmentSettings.automaticLuluRelease}
    from ${printFulfillmentSettings}
    where ${printFulfillmentSettings.id} = 'global'
      and ${printFulfillmentSettings.defaultProvider} = 'lulu'
  ), false)`,
};

const requestJoin = eq(printFulfillments.printRequestId, printRequests.id);
const paymentJoin = and(
  eq(creditLedger.idempotencyKey, sql`'print_order:' || ${printRequests.id}::text`),
  eq(creditLedger.authorId, printFulfillments.authorId),
  eq(creditLedger.creditEventType, 'printOrder'),
  eq(creditLedger.amount, sql`-${printFulfillments.creditsSpent}`),
);
const directPrintPayment = (forFulfillment: boolean) => sql<boolean>`exists (
  select 1 from ${directOrders}
  where ${directPrintOrderMatch}
    and ${
      forFulfillment
        ? sql`${directOrders.status} = 'consumed' and not ${openPrintRefund}`
        : sql`${directOrders.status} in ('consumed','refunded')`
    }
)`;

function purchaserFilter(authorId: string, printRequestId?: string, forFulfillment = false) {
  return and(
    eq(printFulfillments.authorId, authorId),
    eq(printRequests.authorId, authorId),
    customerOrderFilter(forFulfillment),
    printRequestId ? eq(printRequests.id, printRequestId) : undefined,
  );
}

function customerOrderFilter(forFulfillment = false) {
  return and(
    or(
      and(gt(printFulfillments.creditsSpent, 0), isNotNull(creditLedger.idempotencyKey)),
      directPrintPayment(forFulfillment),
    ),
    isNotNull(printFulfillments.ticketId),
    ne(printFulfillments.status, 'awaiting_ticket'),
    inArray(printFulfillments.binding, bindingSchema.options),
    sql`not (${printRequests.printingOptions} ? 'adminPrintOrder')`,
    sql`not (${printRequests.printingOptions} ? 'staffProofRevision')`,
    sql`coalesce(${printRequests.printingOptions}->>'orderKind', 'customer')
      not in ('staff_proof', 'admin_order')`,
  );
}

export function hasPurchaserPrintPayment(authorId: string, printRequestId: string) {
  return purchaserPrintOrderExists(authorId, printRequestId, true);
}

export function hasPurchaserPrintOrders(authorId: string, printRequestId?: string) {
  return purchaserPrintOrderExists(authorId, printRequestId);
}

async function purchaserPrintOrderExists(
  authorId: string,
  printRequestId?: string,
  forFulfillment = false,
) {
  const [row] = await db
    .select({ id: printRequests.id })
    .from(printFulfillments)
    .innerJoin(printRequests, requestJoin)
    .leftJoin(creditLedger, paymentJoin)
    .where(purchaserFilter(authorId, printRequestId, forFulfillment))
    .limit(1);
  return Boolean(row);
}

async function findPurchaserOrder(authorId: string, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db
    .select(detailFields)
    .from(printFulfillments)
    .innerJoin(printRequests, requestJoin)
    .leftJoin(creditLedger, paymentJoin)
    .where(purchaserFilter(authorId, id))
    .limit(1);
  return row ?? null;
}

type OrderRow = NonNullable<Awaited<ReturnType<typeof findPurchaserOrder>>>;
type OrderSummaryRow = Pick<OrderRow, keyof typeof orderFields>;
export type PurchaserPrintStatus =
  | 'received'
  | 'preparing'
  | 'proof_ready'
  | 'on_hold'
  | 'cancellation_requested'
  | 'sent_to_printer'
  | 'in_printing'
  | 'packing'
  | 'shipped'
  | 'delivered'
  | 'cancelled';

function customerStatus(row: OrderSummaryRow, hasCurrentProof: boolean): PurchaserPrintStatus {
  switch (row.requestStatus) {
    case 'cancelled':
    case 'delivered':
    case 'shipped':
    case 'packing':
    case 'in_printing':
      return row.requestStatus;
    case 'error':
      return 'on_hold';
  }
  if (readPrintCancellation(row.printingOptions).cancellationRequestedAt)
    return 'cancellation_requested';
  switch (row.fulfillmentStatus) {
    case 'proof_ready':
      return hasCurrentProof ? 'proof_ready' : 'on_hold';
    case 'submitted':
    case 'manual_sent':
      return 'sent_to_printer';
    case 'preparing':
    case 'submitting':
    case 'manual_dispatching':
      return 'preparing';
    case 'held':
    case 'manual_review':
    case 'manual_uncertain':
    case 'uncertain':
      return 'on_hold';
    default:
      return 'received';
  }
}

type PrintPayment = { cents: number } | { credits: number };

function orderSummary(row: OrderSummaryRow, hasCurrentProof: boolean) {
  const payment: PrintPayment | null =
    typeof row.paidCents === 'number'
      ? { cents: row.paidCents }
      : row.creditsSpent > 0
        ? { credits: row.creditsSpent }
        : null;
  return {
    id: row.id,
    ...readPrintDeliveryPriority(row.printingOptions),
    orderNumber: printOrderNumber(row.id),
    storyId: row.storyId,
    title: row.title?.trim() || null,
    requestedAt: row.requestedAt.toISOString(),
    updatedAt: new Date(Math.max(+row.requestUpdatedAt, +row.fulfillmentUpdatedAt)).toISOString(),
    product: row.isSquare ? ('square' as const) : ('a5' as const),
    binding: bindingSchema.parse(row.binding),
    copies: row.copies,
    payment,
    status: customerStatus(row, hasCurrentProof),
  };
}

export type PurchaserPrintOrderSummary = ReturnType<typeof orderSummary>;

const deliverySchema = shippingSchema.pick({
  name: true,
  street1: true,
  street2: true,
  city: true,
  postcode: true,
  country_code: true,
  state_code: true,
});

function deliveryView(snapshot: unknown) {
  const address = deliverySchema.safeParse(snapshot).data;
  if (!address) return null;
  const { country_code: countryCode, state_code: stateCode, ...streetAddress } = address;
  return { ...streetAddress, countryCode, ...(stateCode ? { stateCode } : {}) };
}

const shipmentFields = {
  carrier_name: z.string().trim().nullish(),
  tracking_id: z.string().trim().nullish(),
  tracking_urls: z.array(z.string()).nullish(),
};

const trackingSchema = z.object({
  tracking: z.array(z.string()).nullish(),
  lines: z
    .array(
      z.object({
        ...shipmentFields,
        carrier: z.string().trim().nullish(),
        status: z.object({ messages: z.object(shipmentFields).nullish() }).nullish(),
      }),
    )
    .nullish(),
});

function trackingUrl(raw: string) {
  const url = URL.parse(raw);
  return url &&
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    !url.username &&
    !url.password
    ? url.href
    : null;
}

function trackingView(vendor: unknown) {
  const data = trackingSchema.safeParse(vendor).data;
  const entries = new Map<
    string,
    { number: string | null; carrier: string | null; url: string | null }
  >();
  for (const line of data?.lines ?? []) {
    const message = line.status?.messages;
    const number = message?.tracking_id || line.tracking_id || null;
    const carrier = message?.carrier_name || line.carrier_name || line.carrier || null;
    const urls = [...(message?.tracking_urls ?? []), ...(line.tracking_urls ?? [])]
      .map(trackingUrl)
      .filter((url): url is string => url !== null);
    for (const url of urls) entries.set(url, { number, carrier, url });
    if (!urls.length && number)
      entries.set(`id:${carrier ?? ''}:${number}`, { number, carrier, url: null });
  }
  for (const raw of data?.tracking ?? []) {
    const url = trackingUrl(raw);
    if (url && !entries.has(url)) entries.set(url, { number: null, carrier: null, url });
  }
  return [...entries.values()];
}

function currentProof(row: OrderSummaryRow) {
  if (!row.proofSentAt || row.requestStatus === 'cancelled' || row.proofVersion < 1) return null;
  const proof = reviewedProof(row);
  if (!proof?.qaPassed || proof.qaCriticalCount > 0) return null;
  const provider = providerSchema.safeParse(row.provider).data;
  const binding = bindingSchema.safeParse(row.binding).data;
  if (!provider || !binding) return null;
  let edition: ReturnType<typeof readSquareEdition> = null;
  try {
    edition = readSquareEdition(row.printingOptions);
  } catch {
    return null;
  }
  if (
    edition &&
    (binding !== 'hardcover' ||
      (proof.pageCount !== edition.pageCount &&
        !(edition.pageCount === 32 && proof.pageCount === 33)))
  )
    return null;
  const quote = quoteSchema.nullable().safeParse(row.quote).data ?? null;
  if (provider === 'lulu' && !isReadyLuluProof(proof, edition, quote)) return null;

  const sourcePageCount = proof.sourcePageCount ?? proof.pageCount;
  const normalizedPageCount = proof.normalizedPageCount ?? sourcePageCount;
  const addedBlankPages = proof.addedBlankPages ?? 0;
  if (
    sourcePageCount !== proof.pageCount ||
    normalizedPageCount !== sourcePageCount + addedBlankPages
  )
    return null;

  const input = {
    storyId: row.storyId,
    orderId: row.id,
    runId: row.runId,
    provider,
    binding,
  };
  try {
    assetFile(proof.interior, input, 'interior');
    assetFile(proof.cover, input, 'cover');
  } catch {
    return null;
  }

  return {
    proof,
    input,
    version: row.proofVersion,
    sourcePageCount,
    normalizedPageCount,
    addedBlankPages,
  };
}

export async function listPurchaserPrintOrders(authorId: string) {
  const rows = await db
    .select(orderFields)
    .from(printFulfillments)
    .innerJoin(printRequests, requestJoin)
    .leftJoin(creditLedger, paymentJoin)
    .where(purchaserFilter(authorId))
    .orderBy(desc(printRequests.requestedAt), desc(printRequests.id));
  return rows.map((row) =>
    orderSummary(row, row.fulfillmentStatus === 'proof_ready' && Boolean(currentProof(row))),
  );
}

export async function getPurchaserPrintOrder(authorId: string, printRequestId: string) {
  const row = await findPurchaserOrder(authorId, printRequestId);
  if (!row) return null;
  const current = currentProof(row);
  const endpoint = `/api/print-orders/${row.id}/proof/${row.proofVersion}`;
  const summary = orderSummary(row, Boolean(current));
  const hasMatchingReview =
    current && readProofReview(row)?.proofIdentity === proofReviewIdentity(row, current.proof);
  const review = getPrintProofReview({
    proofVersion: row.proofVersion,
    proofReviews: hasMatchingReview ? row.proofReviews : null,
  });
  const readyForReview =
    current !== null && row.fulfillmentStatus === 'proof_ready' && !row.leaseId;
  const proofPending = !row.proofSentAt && ['pending', 'preparing'].includes(row.fulfillmentStatus);
  const receiptPolicy = proofPending
    ? z.object({ receiptPolicy: printReceiptPolicySchema }).safeParse(row.printingOptions).data
        ?.receiptPolicy
    : undefined;
  const activePrintOrder =
    row.requestStatus === 'requested' &&
    !row.holdReason &&
    !row.vendor &&
    review.status !== 'objection' &&
    (readyForReview || proofPending);
  const automaticRelease =
    (row.provider === 'manual' &&
      row.automaticPartnerEnabled &&
      review.status !== 'staff_review') ||
    (row.provider === 'lulu' &&
      row.automaticReleaseEnabled &&
      (readyForReview
        ? review.automaticLuluRelease && row.nextAutomaticReleaseAt != null
        : receiptPolicy?.provider === 'lulu' && receiptPolicy.automaticFulfillment));
  const deliveryEstimate =
    row.provider === 'lulu' &&
    row.fulfillmentStatus === 'submitted' &&
    ['sent_to_printer', 'in_printing', 'packing', 'shipped'].includes(summary.status)
      ? quoteSchema.safeParse(row.quote).data?.estimatedArrival
      : undefined;
  const { cancellation, cancellationRequestedAt } = readPrintCancellation(row.printingOptions);
  const external = row.externalRefund;
  const christmasDeliveryBy = readChristmasDeliveryBy(row.printingOptions);
  return {
    ...summary,
    delivery: deliveryView(row.shippingSnapshot),
    ...(christmasDeliveryBy && { christmasDeliveryBy }),
    reviewDeadline: review.deadline,
    reviewStatus: review.status,
    reviewDurationHours: review.durationHours ?? receiptPolicy?.proofReviewHours ?? null,
    releasePlan: activePrintOrder
      ? automaticRelease
        ? ('automatic' as const)
        : ('team' as const)
      : null,
    canApproveProof:
      activePrintOrder &&
      readyForReview &&
      (review.status === 'awaiting_response' || review.status === 'window_ended'),
    estimatedArrival: deliveryEstimate ?? null,
    usesLulu: row.provider === 'lulu',
    canRequestCancellation: !cancellationRequestedAt && canCancelBeforeDispatch(row),
    refund: {
      creditsReturned: cancellation?.creditsReturned ?? 0,
      walletCentsReturned: cancellation?.walletCentsReturned ?? 0,
      externalCentsReturned: external?.refunded ?? 0,
      externalStatus: external?.pending
        ? ('pending' as const)
        : cancellation && external && external.refunded < external.paid
          ? ('review' as const)
          : null,
    },
    proof: current && {
      version: current.version,
      sourcePageCount: current.sourcePageCount,
      normalizedPageCount: current.normalizedPageCount,
      addedBlankPages: current.addedBlankPages,
      interiorUrl: `${endpoint}/interior`,
      coverUrl: `${endpoint}/cover`,
    },
    tracking: trackingView(row.vendor),
  };
}

export type PurchaserPrintOrder = NonNullable<Awaited<ReturnType<typeof getPurchaserPrintOrder>>>;

export const supportPrintOrderLookupSchema = z.object({
  purchaserEmail: z.string().trim().max(255).email().toLowerCase(),
  orderReference: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.union([z.uuid(), z.string().regex(/^(?:[a-f0-9]{8}|#[a-f0-9]{4})$/)])),
});

function supportOrderReferenceFilter(reference: string) {
  if (reference.startsWith('#')) {
    return eq(sql`split_part(${printFulfillments.ticketId}::text, '-', 2)`, reference.slice(1));
  }
  if (reference.length === 8) {
    return eq(sql`left(${printRequests.id}::text, 8)`, reference);
  }
  return or(eq(printRequests.id, reference), eq(printFulfillments.ticketId, reference));
}

export async function getSupportPrintOrder({
  purchaserEmail,
  orderReference,
}: z.infer<typeof supportPrintOrderLookupSchema>) {
  const rows = await db
    .select({
      ...orderFields,
      ticketId: printFulfillments.ticketId,
      held: sql<boolean>`${printFulfillments.holdReason} is not null`,
      orderLocale: sql<string | null>`${printFulfillments.emailVariables}->>'language'`,
      vendor: printFulfillments.vendor,
    })
    .from(printFulfillments)
    .innerJoin(printRequests, requestJoin)
    .leftJoin(creditLedger, paymentJoin)
    .where(
      and(
        customerOrderFilter(),
        eq(printRequests.authorId, printFulfillments.authorId),
        eq(sql`lower(trim(${printFulfillments.emailVariables}->>'email'))`, purchaserEmail),
        supportOrderReferenceFilter(orderReference),
      ),
    )
    .limit(2);

  const [row] = rows;
  if (rows.length !== 1 || !row?.ticketId) return null;

  const current = currentProof(row);
  const { orderNumber, product, binding, copies, status, requestedAt, updatedAt } = orderSummary(
    row,
    Boolean(current),
  );
  const locale = normalizeLocale(row.orderLocale?.trim());
  return {
    printRequestId: row.id,
    ...readPrintDeliveryPriority(row.printingOptions),
    ticketId: row.ticketId,
    orderNumber,
    orderUrl: `${APP_BASE_URL}${printOrderPath(locale, row.id)}`,
    product,
    binding,
    copies,
    status: row.held && status === 'proof_ready' ? 'on_hold' : status,
    requestedAt,
    updatedAt,
    proof: {
      version: row.proofVersion,
      state: current
        ? ('available' as const)
        : row.proofSentAt
          ? ('unavailable' as const)
          : ('not_sent' as const),
      sentAt: row.proofSentAt?.toISOString() ?? null,
    },
    tracking: trackingView(row.vendor),
  };
}

const downloadTtl = 5 * 60_000;
export async function getPurchaserProofDownload(
  authorId: string,
  printRequestId: string,
  version: number,
  kind: 'interior' | 'cover',
) {
  const order = await findPurchaserOrder(authorId, printRequestId);
  if (!order || order.proofVersion !== version) return null;
  const current = currentProof(order);
  if (!current) return null;
  const url = await signedProofLink(current.proof[kind], current.input, kind, downloadTtl);
  // Signing can take an external round trip. Check for replacement before returning the URL.
  const latest = await findPurchaserOrder(authorId, printRequestId);
  if (!latest || latest.proofVersion !== version || latest.runId !== order.runId) return null;
  const latestProof = currentProof(latest);
  if (
    !latestProof ||
    latestProof.proof[kind].object !== current.proof[kind].object ||
    latestProof.proof[kind].generation !== current.proof[kind].generation
  )
    return null;
  return url;
}
