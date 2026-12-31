import {
  assignmentOf,
  printTitle,
  lockAssignedPrinter,
  printerEmailDefaults,
  printerProofUsesLinks,
} from './printer-message';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  authors,
  printFulfillments,
  printFulfillmentCosts,
  printRequests,
  printProviders,
  printFulfillmentSettings,
  stories,
} from '@/db/schema';
import { getEnvironmentConfig } from '@/config/environment';
import { notifyAdminPrintDispatched } from './ticket-dispatch';
import {
  findLuluJob,
  getLuluCoverDimensions,
  getLuluJob,
  getLuluJobCosts,
  LuluAuthenticationError,
  LuluHttpError,
  luluConfigured,
  quoteLuluOrderOptions,
  submitLuluJob,
  validateLuluFile,
  validateLuluFileDetailed,
} from '@/lib/lulu/client';
import { getPrintSettings } from './checkout';
import { fasterLuluShippingLevel, fasterLuluShippingOffer } from '@/lib/lulu/shipping-service';
import { LuluAddressReviewError, luluAddressReviewSchema } from '@/lib/lulu/address-review';
import { convertLuluCostToEur, recordLuluNativeCost } from './lulu-costs';
import { luluOrderNumberPattern, printOrderNumber, printOrderNumberInUse } from './order-number';
import {
  bindingSchema,
  emailVariablesSchema,
  forceLayoutConfirmationSchema,
  luluPackageId,
  luluPageCountSupported,
  PrintError,
  printReceiptPolicySchema,
  proofSchema,
  providerSchema,
  quoteSchema,
  readDirectPrintOrderId,
  readPrintDeliveryPriority,
  shippingSchema,
  urgentPrinterReason,
  vendorSchema,
  validateLuluShipping,
  type PrintAsset,
  type PrintShippingAddress,
  type PrintProof,
  type PrintProvider,
  type PrintQuote,
  type PrintShippingOffer,
  type PrintVendor,
} from './contracts';
import {
  assetFile,
  ensureProofFileAvailable,
  recheckOrderProof,
  renderOrderProof,
  signedProofLink,
  verifyProofFile,
} from './proof';
import {
  acceptedPageCount,
  hasLuluFileValidation,
  isReadyLuluProof,
  readCompletedProof,
  reviewedProof,
  acceptedLayout,
  canForceAcceptMissingContent,
  editorialOnly,
  layoutReviewEntry,
  manuscriptMissingCode,
  readLuluPreparation,
  withManuscriptRecheck,
  type CompletedProof,
  type LuluPreparation,
} from './proof-validation';
import * as luluClient from '@/lib/lulu/client';
import {
  approvedSquareSupplier,
  getPublishedSquareEdition,
  readSquareEdition,
  requireSquareSupplier,
  squareLuluAuthorization,
  type PremiumSquareEdition,
} from './premium-edition';
import { getPurchaserPrintOrder, hasPurchaserPrintPayment } from './purchaser-orders';
import { canCancelBeforeDispatch, readPrintCancellation } from './cancellation-state';
import {
  getPrintProofReview,
  proofReviewIdentity,
  readProofReview,
  readProofReviewIssues,
  type ProofReviewIssue,
  type ProofReviewSnapshot,
} from './proof-review';

const duration = {
  preview: 20 * 60_000,
  customer: 6 * 24 * 60 * 60_000,
  supplier: 2 * 24 * 60 * 60_000,
  lease: 22 * 60_000,
  automaticRetry: 15 * 60_000,
};
const automaticReleaseActor = 'system:print-proof-review';
const receiptPolicySchema = z.object({ receiptPolicy: printReceiptPolicySchema });
const LULU_CANCELABLE_STATUSES = new Set([
  'CREATED',
  'UNPAID',
  'PAYMENT_IN_PROGRESS',
  'PRODUCTION_DELAYED',
  'PRODUCTION_READY',
]);
const editable = ['pending', 'proof_ready', 'held', 'manual_review'];
export const views = () =>
  db
    .select({ fulfillment: printFulfillments, request: printRequests })
    .from(printFulfillments)
    .innerJoin(printRequests, eq(printRequests.id, printFulfillments.printRequestId));

export async function readOrder(id: string) {
  const [row] = await views().where(eq(printFulfillments.printRequestId, id));
  if (!row) throw new PrintError('print_order_not_found', 'The print request was not found.', 404);
  return row;
}

export type Order = Awaited<ReturnType<typeof readOrder>>;
// Hold the same wallet and order locks as refunds until the supplier reservation commits.
async function assertDispatchPayment(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  order: Order,
) {
  const id = readDirectPrintOrderId(order.request.printingOptions);
  if (!id) return;
  const { lockDirectOrder, hasOpenDirectRefund } = await import('@/lib/direct-payments/orders');
  const paid = await lockDirectOrder(tx, order.fulfillment.authorId, id);
  if (
    !paid ||
    paid.product !== 'print' ||
    paid.status !== 'consumed' ||
    paid.actionId !== order.request.id ||
    paid.targetId !== order.request.storyId ||
    (await hasOpenDirectRefund(tx, id))
  ) {
    throw new PrintError('payment_not_confirmed', 'The print payment requires review.', 409);
  }
}
type Changes = Partial<typeof printFulfillments.$inferInsert>;
type LuluOffers = Awaited<ReturnType<typeof quoteLuluOrderOptions>>;

export function isStaffProof(order: Order) {
  const options = order.request.printingOptions;
  return Boolean(
    options &&
    typeof options === 'object' &&
    ('staffProofRevision' in options ||
      ('orderKind' in options && options.orderKind === 'staff_proof')),
  );
}

export function isAdminOrder(order: Order) {
  if (isStaffProof(order)) return true;
  const options = order.request.printingOptions;
  return Boolean(
    options &&
    typeof options === 'object' &&
    ('adminPrintOrder' in options ||
      ('orderKind' in options && options.orderKind === 'admin_order')),
  );
}

function authorizeSquareLuluOrder(order: Order, edition: PremiumSquareEdition, country: string) {
  const { binding, copies, creditsSpent } = order.fulfillment;
  const staffProof = isStaffProof(order);
  if (binding !== 'hardcover' || (staffProof && (copies !== 1 || creditsSpent !== 0))) {
    throw new PrintError(
      'square_lulu_invalid_order',
      'Lulu requires a square hardcover and limits staff proofs to one copy with no customer charge.',
    );
  }
  const authorization = squareLuluAuthorization(country, staffProof);
  if (authorization.error) throw authorization.error;
  const { supplier } = authorization;
  if (
    edition.luluEnvironment &&
    (edition.luluEnvironment !== supplier.luluEnvironment ||
      edition.podPackageId?.replaceAll('.', '') !== supplier.podPackageId.replaceAll('.', ''))
  ) {
    throw new PrintError(
      'square_supplier_changed',
      'Restore the Lulu environment and product pinned to this order.',
    );
  }
  return supplier;
}

function requireLuluCeiling(ceiling: number) {
  if (ceiling <= 0) {
    throw new PrintError('lulu_ceiling_unset', 'Set a positive landed EUR ceiling for Lulu.');
  }
}

async function authorizeSquareLuluPreparation(
  order: Order,
  edition: PremiumSquareEdition,
  ceiling: number,
) {
  const shipping = validateLuluShipping(shippingSchema.parse(order.fulfillment.shippingSnapshot));
  const supplier = authorizeSquareLuluOrder(order, edition, shipping.country_code);
  requireLuluCeiling(ceiling);
  await requireAvailablePrintCountry(shipping.country_code);
  return supplier;
}

// Preserve already pinned 32-page interiors when resuming older orders.
function squarePrintCount(order: Order, edition: PremiumSquareEdition): 32 | 33 {
  const saved =
    readLuluPreparation(order.fulfillment.proof) ?? readCompletedProof(order.fulfillment.proof);
  return edition.pageCount === 32 && saved?.pageCount === 32 ? 32 : 33;
}

function renderInput(order: Order) {
  const edition = readSquareEdition(order.request.printingOptions);
  const provider = providerSchema.parse(order.fulfillment.provider);
  const binding = bindingSchema.parse(order.fulfillment.binding);
  if (edition && binding !== 'hardcover')
    throw new PrintError('square_binding_required', 'Square proofs require hardcover binding.');
  return {
    storyId: order.request.storyId,
    orderId: order.request.id,
    runId: order.fulfillment.runId,
    ...(order.fulfillment.priorSourceRunId && !edition
      ? { previousRunId: order.fulfillment.priorSourceRunId }
      : {}),
    provider,
    binding,
    ...(edition
      ? {
          premiumBook: edition.premiumBook,
          premiumPageCount: squarePrintCount(order, edition),
          ...(provider === 'lulu' ? { podPackageId: edition.podPackageId } : {}),
        }
      : {}),
  };
}

function requireSquareProofPageCount(
  order: Order,
  edition: PremiumSquareEdition | null,
  pageCount: number,
) {
  if (edition && pageCount !== squarePrintCount(order, edition))
    throw new PrintError(
      'square_page_count_mismatch',
      `The square hardcover proof must match the order’s ${squarePrintCount(order, edition)}-page edition.`,
    );
}

export function proofLinks(order: Order, proof: PrintProof, expires: number) {
  const input = renderInput(order);
  return Promise.all([
    signedProofLink(proof.interior, input, 'interior', expires),
    signedProofLink(proof.cover, input, 'cover', expires),
  ]);
}

async function leaseUpdate(order: Order, leaseId: string, changes: Changes) {
  const [row] = await db
    .update(printFulfillments)
    .set({ ...changes, updatedAt: new Date() })
    .where(
      and(
        eq(printFulfillments.printRequestId, order.request.id),
        eq(printFulfillments.leaseId, leaseId),
      ),
    )
    .returning();
  if (!row)
    throw new PrintError('stale_print_attempt', 'This order changed while the operation ran.');
  return { ...order, fulfillment: row };
}

function nextRevisionTime(order: Order) {
  return new Date(Math.max(Date.now(), order.fulfillment.updatedAt.getTime() + 1));
}

export async function editableUpdate(
  order: Order,
  changes: Changes,
  writer: Pick<typeof db, 'update'> = db,
  preparationLeaseId?: string,
) {
  const [row] = await writer
    .update(printFulfillments)
    .set({ ...changes, updatedAt: nextRevisionTime(order) })
    .where(
      and(
        eq(printFulfillments.printRequestId, order.request.id),
        eq(printFulfillments.proofVersion, order.fulfillment.proofVersion),
        eq(printFulfillments.status, order.fulfillment.status),
        eq(printFulfillments.updatedAt, order.fulfillment.updatedAt),
        preparationLeaseId
          ? eq(printFulfillments.leaseId, preparationLeaseId)
          : isNull(printFulfillments.leaseId),
      ),
    )
    .returning();
  if (!row)
    throw new PrintError(
      'stale_print_attempt',
      'The print order changed. Reload it and try again.',
    );
  return { ...order, fulfillment: row };
}

function requireEditable(order: Order) {
  if (!editable.includes(order.fulfillment.status) || order.fulfillment.leaseId) {
    throw new PrintError(
      'print_order_locked',
      'This order cannot be changed while fulfillment is active.',
    );
  }
}

async function notifyProof(order: Order, proof: PrintProof) {
  const { printEmailPaymentAmounts } = await import('./order-receipt');
  const config = getEnvironmentConfig();
  const { proofReviewPlan, CreditCost, PaidAmountCents, ...variables } = emailVariablesSchema
    .omit({ proofReplyReceipts: true, proofEmailExhausted: true })
    .parse(order.fulfillment.emailVariables);
  const [interiorDownloadUrl, coverDownloadUrl] = await proofLinks(order, proof, duration.customer);
  const response = await fetch(new URL('/email/print-order-proof', config.notification.engineUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': config.notification.apiKey },
    body: JSON.stringify({
      printRequestId: order.request.id,
      ...readPrintDeliveryPriority(order.request.printingOptions),
      proofVersion: order.fulfillment.proofVersion,
      purchaserOrderPageAvailable: true,
      ...(proofReviewPlan?.proofVersion === order.fulfillment.proofVersion && {
        purchaserReview: {
          windowHours: proofReviewPlan.windowHours,
          automaticFulfillment: proofReviewPlan.automaticFulfillment,
        },
      }),
      recipient: { email: variables.email, name: variables.name, language: variables.language },
      variables: {
        ...variables,
        ...printEmailPaymentAmounts(order.request.printingOptions, { CreditCost, PaidAmountCents }),
        readStoryURL: new URL(
          `/${variables.language}/stories/read/${order.request.storyId}`,
          variables.listenURL,
        ).href,
        shareStoryURL: new URL(
          `/${variables.language}/stories/${order.request.storyId}`,
          variables.listenURL,
        ).href,
      },
      interiorUri: `gs://${proof.interior.bucket}/${proof.interior.object}`,
      coverUri: `gs://${proof.cover.bucket}/${proof.cover.object}`,
      interiorGeneration: proof.interior.generation,
      coverGeneration: proof.cover.generation,
      interiorSha256: proof.interior.sha256,
      coverSha256: proof.cover.sha256,
      interiorDownloadUrl,
      coverDownloadUrl,
      revised: variables.previousProofMayHaveSent ?? false,
    }),
    signal: AbortSignal.timeout(45_000),
  });
  const outcome = await response.json().catch(() => null);
  if (
    response.status === 503 &&
    z
      .object({
        data: z.object({ deliveryStatus: z.literal('failed'), retryExhausted: z.literal(true) }),
      })
      .safeParse(outcome).success
  ) {
    throw new PrintError(
      'print_proof_email_exhausted',
      'Proof email delivery failed repeatedly. Investigate delivery before preparing a new proof.',
    );
  }
  const confirmation = z
    .object({
      success: z.literal(true),
      data: z.object({ deliveryStatus: z.literal('sent'), sentAt: z.iso.datetime().optional() }),
    })
    .safeParse(outcome).data;
  if (
    response.status !== 200 ||
    (readSquareEdition(order.request.printingOptions) && !confirmation) ||
    (proofReviewPlan && !confirmation?.data.sentAt)
  ) {
    throw new PrintError('print_proof_email_pending', 'Proof email delivery is pending.', 502);
  }
  return confirmation?.data.sentAt ? new Date(confirmation.data.sentAt) : new Date();
}

function sameProofAsset(a: PrintAsset, b: PrintAsset) {
  return (
    a.bucket === b.bucket &&
    a.object === b.object &&
    a.generation === b.generation &&
    a.sha256 === b.sha256 &&
    a.size === b.size
  );
}

async function generateLuluProof(
  order: Order,
  leaseId: string,
  edition: PremiumSquareEdition | null,
  getQuote: ReturnType<typeof quoteForSnapshot>,
) {
  const input = renderInput(order);
  const podPackageId = edition ? requireSquareSupplier(edition) : luluPackageId(input.binding);
  let stage = readLuluPreparation(order.fulfillment.proof);
  const save = async (value: LuluPreparation) => {
    order = await leaseUpdate(order, leaseId, {
      proof: edition ? { squareLuluPreparation: value } : { luluPreparation: value },
    });
    return value;
  };
  if (edition) await getQuote(podPackageId, squarePrintCount(order, edition));
  if (!stage) {
    const preliminary = await renderOrderProof(input);
    requireSquareProofPageCount(order, edition, preliminary.pageCount);
    if (!edition && !luluPageCountSupported(input.binding, preliminary.pageCount)) {
      if (input.binding === 'hardcover') {
        throw new PrintError(
          'unsupported_hardcover',
          'The hardcover page count is outside Lulu limits. Review fulfillment manually.',
        );
      }
      const fallback = await leaseUpdate(order, leaseId, {
        provider: 'manual',
        priorSourceRunId: null,
        runId: randomUUID(),
        lastError: 'Lulu page count is out of range. Use manual fulfillment.',
      });
      return {
        order: fallback,
        proof: proofSchema.parse(await renderOrderProof(renderInput(fallback))),
      };
    }
    if (!edition) await getQuote(podPackageId, preliminary.pageCount);
    await verifyProofFile(preliminary.interior, input, 'interior');
    stage = await save({
      interior: preliminary.interior,
      pageCount: preliminary.pageCount,
      podPackageId,
    });
  }
  requireSquareProofPageCount(order, edition, stage.pageCount);
  if (stage.podPackageId !== podPackageId) {
    throw new PrintError(
      'lulu_print_profile_changed',
      'Prepare a new proof for the configured Lulu product.',
    );
  }
  let coverParameters = stage.coverParameters;
  if (!coverParameters) {
    const preliminary = stage;
    const sourceUrl = await signedProofLink(
      preliminary.interior,
      input,
      'interior',
      duration.supplier,
    );
    const validation = await validateLuluFileDetailed(
      'interior',
      {
        sourceUrl,
        podPackageId,
        pageCount: preliminary.pageCount,
        requirePackageMatch: Boolean(edition),
      },
      preliminary.interiorValidationId,
      async (id) => {
        await save({ ...preliminary, interiorValidationId: id });
      },
    ).catch(async (error: unknown) => {
      if (
        error instanceof LuluHttpError &&
        error.status === 404 &&
        preliminary.interiorValidationId
      ) {
        await save({ ...preliminary, interiorValidationId: undefined });
        throw new PrintError(
          'lulu_interior_validation_expired',
          'The Lulu interior validation expired. Preparation will retry the same PDF.',
          502,
        );
      }
      if (
        error instanceof Error &&
        [
          'LULU_INTERIOR_REJECTED',
          'LULU_INTERIOR_MISMATCH',
          'LULU_VALIDATION_ID_MISMATCH',
        ].includes(error.message)
      ) {
        await save({ ...preliminary, interiorValidationId: undefined });
      }
      throw error;
    });
    const pageCount = validation.normalizedPageCount;
    if (
      !acceptedPageCount(preliminary.pageCount, pageCount) ||
      (!edition && !luluPageCountSupported(input.binding, pageCount)) ||
      validation.sourcePageCount !== preliminary.pageCount ||
      validation.addedBlankPages !== pageCount - preliminary.pageCount
    ) {
      await save({ ...preliminary, interiorValidationId: undefined });
      throw new Error('LULU_INTERIOR_MISMATCH');
    }
    const dimensions = await getLuluCoverDimensions({ podPackageId, pageCount });
    coverParameters = { pageCount, dimensions };
    stage = await save({ ...preliminary, interiorValidationId: validation.id, coverParameters });
  }
  if (
    !stage.interiorValidationId ||
    !acceptedPageCount(stage.pageCount, coverParameters.pageCount)
  ) {
    throw new PrintError(
      'invalid_lulu_validation',
      'The proof has invalid Lulu page-count evidence.',
    );
  }
  let rendered = stage.renderedProof;
  if (!rendered) {
    rendered = proofSchema.parse(
      await renderOrderProof(
        input,
        coverParameters.dimensions,
        edition || coverParameters.pageCount !== stage.pageCount
          ? coverParameters.pageCount
          : undefined,
      ),
    );
    requireSquareProofPageCount(order, edition, rendered.pageCount);
    if (
      rendered.pageCount !== stage.pageCount ||
      !sameProofAsset(rendered.interior, stage.interior)
    ) {
      throw new PrintError(
        'print_proof_mismatch',
        'The interior changed while preparing the cover.',
      );
    }
    await verifyProofFile(rendered.cover, input, 'cover');
    stage = await save({ ...stage, renderedProof: rendered });
  }
  const proof: CompletedProof = {
    ...rendered,
    podPackageId,
    interiorValidationId: stage.interiorValidationId,
    sourcePageCount: stage.pageCount,
    normalizedPageCount: coverParameters.pageCount,
    addedBlankPages: coverParameters.pageCount - stage.pageCount,
    coverDimensions: coverParameters.dimensions,
  };
  if (!reviewedProof(order.fulfillment, proof)?.qaPassed) return { order, proof };

  const validatedInterior = stage;
  const sourceUrl = await signedProofLink(proof.cover, input, 'cover', duration.supplier);
  try {
    const coverValidationId = await validateLuluFile(
      'cover',
      {
        sourceUrl,
        podPackageId,
        pageCount: coverParameters.pageCount,
        requirePackageMatch: Boolean(edition),
      },
      stage.coverValidationId,
      async (id) => {
        await save({ ...validatedInterior, coverValidationId: id });
      },
    );
    return {
      order,
      proof: {
        ...proof,
        coverValidationId,
        ...(edition ? { squareLuluValidated: true as const } : { a5LuluValidated: true as const }),
      },
    };
  } catch (error) {
    if (
      error instanceof LuluHttpError &&
      error.status === 404 &&
      validatedInterior.coverValidationId
    ) {
      await save({ ...validatedInterior, coverValidationId: undefined });
      throw new PrintError(
        'lulu_cover_validation_expired',
        'The Lulu cover validation expired. Preparation will retry the same PDF.',
        502,
      );
    }
    if (
      error instanceof Error &&
      ['LULU_COVER_REJECTED', 'LULU_VALIDATION_ID_MISMATCH'].includes(error.message)
    ) {
      await save({ ...validatedInterior, coverValidationId: undefined });
    }
    throw error;
  }
}

export function requiresGround(order: Order) {
  return readPrintDeliveryPriority(order.request.printingOptions).deliveryPriority === 'faster';
}

function requireGroundOffer(rates: LuluOffers) {
  if (!fasterLuluShippingOffer(rates.cheapest, rates.options)) {
    throw new PrintError(
      'faster_delivery_unavailable',
      'Lulu Ground is no longer available as a faster option. Review the paid delivery upgrade before proceeding.',
    );
  }
}

// A changed page count after supplier normalization needs a fresh cost calculation.
function quoteForSnapshot(order: Order) {
  const cached = new Map<string, LuluOffers>();
  const shippingAddress =
    order.fulfillment.provider === 'lulu'
      ? validateLuluShipping(shippingSchema.parse(order.fulfillment.shippingSnapshot))
      : null;
  return async (podPackageId: string, pageCount: number) => {
    const key = `${podPackageId}/${pageCount}`;
    const existing = cached.get(key);
    if (existing) return existing;
    if (!shippingAddress)
      throw new PrintError('print_provider_changed', 'Prepare this order for Lulu first.');
    const quote = await quoteLuluOrderOptions({
      shippingAddress,
      copies: order.fulfillment.copies,
      podPackageId,
      pageCount,
    });
    cached.set(key, quote);
    return quote;
  };
}

function addressReviewHold(order: Order, error: LuluAddressReviewError): Changes {
  return {
    status: 'held',
    holdReason: 'Confirm the delivery address before preparing this order for Lulu.',
    nextAutomaticReleaseAt: null,
    quote: null,
    shippingSnapshot: {
      ...(order.fulfillment.shippingSnapshot as object),
      luluAddressReview: {
        proofVersion: order.fulfillment.proofVersion,
        suggested: error.suggested,
      },
    },
  };
}

function availableForPreparation(now: Date) {
  return and(
    inArray(printFulfillments.status, ['pending', 'preparing']),
    isNotNull(printFulfillments.ticketId),
    isNull(printFulfillments.holdReason),
    or(
      isNull(printFulfillments.leaseId),
      isNull(printFulfillments.leaseUntil),
      lte(printFulfillments.leaseUntil, now),
    ),
  );
}

export async function processPrintProof(id: string) {
  let order = await readOrder(id);
  const leaseId = randomUUID();
  const now = new Date();
  const [claimed] = await db
    .update(printFulfillments)
    .set({
      status: 'preparing',
      leaseId,
      leaseUntil: new Date(now.getTime() + duration.lease),
      updatedAt: now,
    })
    .where(and(eq(printFulfillments.printRequestId, id), availableForPreparation(now)))
    .returning();
  if (!claimed) return readOrder(id);
  order = { ...order, fulfillment: claimed };
  try {
    // A held order may have been rebound between the initial read and the worker claim.
    order = await readOrder(id);
    if (order.fulfillment.leaseId !== leaseId) return order;
    const edition = readSquareEdition(order.request.printingOptions);
    if (edition && order.fulfillment.provider === 'lulu') {
      try {
        await authorizeSquareLuluPreparation(
          order,
          edition,
          (await getPrintSettings()).maxEurPerCopy,
        );
      } catch (error) {
        if (!(error instanceof PrintError)) throw error;
        return await leaseUpdate(order, leaseId, {
          status: 'held',
          holdReason: error.message,
          leaseId: null,
          leaseUntil: null,
        });
      }
    }
    const getQuote = quoteForSnapshot(order);
    let proof = reviewedProof(order.fulfillment);
    let quote = quoteSchema.nullable().parse(order.fulfillment.quote);
    if (
      order.fulfillment.provider === 'lulu' &&
      (proof || quote || order.fulfillment.proofSentAt) &&
      (!proof || proof.qaPassed) &&
      !hasLuluFileValidation(proof, edition) &&
      !isReadyLuluProof(proof, edition, quote)
    ) {
      order = await leaseUpdate(order, leaseId, {
        ...proofRevisionChanges(order),
        status: 'preparing',
      });
      proof = null;
      quote = null;
    }
    if (!proof) {
      if (order.fulfillment.provider === 'lulu') {
        ({ order, proof } = await generateLuluProof(order, leaseId, edition, getQuote));
      } else {
        proof = proofSchema.parse(await renderOrderProof(renderInput(order)));
        requireSquareProofPageCount(order, edition, proof.pageCount);
      }
      if (order.fulfillment.provider === 'manual') {
        const input = renderInput(order);
        await Promise.all([
          verifyProofFile(proof.interior, input, 'interior'),
          verifyProofFile(proof.cover, input, 'cover'),
        ]);
      }
      order = await leaseUpdate(order, leaseId, { proof });
      proof = reviewedProof(order.fulfillment, proof)!;
    }
    requireSquareProofPageCount(order, edition, proof.pageCount);
    if (!proof.qaPassed || proof.qaCriticalCount > 0) {
      return await leaseUpdate(order, leaseId, {
        status: 'manual_review',
        lastError: 'Proof QA requires review.',
        leaseId: null,
        leaseUntil: null,
      });
    }
    if (order.fulfillment.provider === 'lulu' && !isReadyLuluProof(proof, edition, quote)) {
      if (!hasLuluFileValidation(proof, edition) || !proof.podPackageId) {
        throw new PrintError('invalid_lulu_validation', 'Lulu must validate both proof PDFs.');
      }
      const rates = await getQuote(proof.podPackageId, proof.normalizedPageCount);
      if (requiresGround(order)) requireGroundOffer(rates);
      quote = buildShippingQuote(
        rates,
        order.fulfillment.copies,
        { podPackageId: proof.podPackageId, normalizedPageCount: proof.normalizedPageCount },
        requiresGround(order) ? fasterLuluShippingLevel : undefined,
      );
      order = await leaseUpdate(order, leaseId, { quote });
    }
    let delivery: Changes = {};
    if (!order.fulfillment.proofSentAt && !isAdminOrder(order)) {
      let variables = emailVariablesSchema.parse(order.fulfillment.emailVariables);
      if (!variables.proofEmailAttempted) {
        const row = order.fulfillment;
        const paid =
          (row.creditsSpent > 0 || readDirectPrintOrderId(order.request.printingOptions)) &&
          (await hasPurchaserPrintPayment(row.authorId, order.request.id));
        if (paid) {
          const settings = await getPrintSettings();
          const policy = receiptPolicySchema.safeParse(order.request.printingOptions).data
            ?.receiptPolicy;
          variables = {
            ...variables,
            proofReviewPlan: {
              proofVersion: row.proofVersion,
              windowHours: settings.proofReviewHours,
              automaticFulfillment:
                row.provider === 'lulu' &&
                policy?.provider === 'lulu' &&
                policy.automaticFulfillment,
              attemptedAt: new Date().toISOString(),
            },
          };
        }
        order = await leaseUpdate(order, leaseId, {
          emailVariables: { ...variables, proofEmailAttempted: true },
        });
      }
      const sentAt = await notifyProof(order, proof);
      const row = order.fulfillment;
      const plan = variables.proofReviewPlan;
      if (plan?.proofVersion === row.proofVersion) {
        const deadline = new Date(sentAt.getTime() + plan.windowHours * 60 * 60_000);
        const review: ProofReviewSnapshot = {
          sentAt: sentAt.toISOString(),
          durationHours: plan.windowHours,
          deadline: deadline.toISOString(),
          proofIdentity: proofReviewIdentity(row, proof),
          automaticLuluRelease: plan.automaticFulfillment,
        };
        delivery = {
          proofSentAt: sentAt,
          proofReviews: { ...(row.proofReviews as object), [row.proofVersion]: review },
          nextAutomaticReleaseAt: plan.automaticFulfillment ? deadline : null,
        };
      } else {
        delivery = { proofSentAt: sentAt };
      }
    }
    return await leaseUpdate(order, leaseId, {
      ...delivery,
      quote,
      status: 'proof_ready',
      lastError:
        order.fulfillment.provider === claimed.provider ? null : order.fulfillment.lastError,
      leaseId: null,
      leaseUntil: null,
    });
  } catch (error) {
    if (error instanceof PrintError && error.code === 'stale_print_attempt') return readOrder(id);
    if (error instanceof PrintError && error.code === 'print_proof_email_exhausted') {
      return leaseUpdate(order, leaseId, {
        status: 'manual_review',
        lastError: error.message,
        nextAutomaticReleaseAt: null,
        emailVariables: {
          ...emailVariablesSchema.parse(order.fulfillment.emailVariables),
          proofEmailExhausted: true,
        },
        leaseId: null,
        leaseUntil: null,
      });
    }
    if (error instanceof LuluAddressReviewError) {
      return leaseUpdate(order, leaseId, {
        ...addressReviewHold(order, error),
        leaseId: null,
        leaseUntil: null,
      });
    }
    if (
      error instanceof PrintError &&
      ['shipping_details_required', 'faster_delivery_unavailable'].includes(error.code)
    ) {
      return leaseUpdate(order, leaseId, {
        status: 'held',
        holdReason: error.message,
        quote: null,
        nextAutomaticReleaseAt: null,
        leaseId: null,
        leaseUntil: null,
      });
    }
    if (error instanceof Error && error.message === 'LULU_NO_TRACKED_SHIPPING') {
      if (requiresGround(order) || order.fulfillment.binding === 'hardcover') {
        return leaseUpdate(order, leaseId, {
          status: 'held',
          holdReason: requiresGround(order)
            ? 'No tracked Lulu Ground service is available for this paid upgrade.'
            : 'No tracked hardcover shipping is available.',
          nextAutomaticReleaseAt: null,
          leaseId: null,
          leaseUntil: null,
        });
      }
      const variables = emailVariablesSchema.parse(order.fulfillment.emailVariables);
      return leaseUpdate(order, leaseId, {
        emailVariables: {
          ...variables,
          previousProofMayHaveSent: Boolean(
            variables.previousProofMayHaveSent ||
            variables.proofEmailAttempted ||
            order.fulfillment.proofSentAt,
          ),
          proofEmailAttempted: false,
          proofEmailExhausted: undefined,
          proofReviewPlan: undefined,
        },
        status: 'pending',
        provider: 'manual',
        priorSourceRunId: null,
        runId: randomUUID(),
        proofVersion:
          order.fulfillment.proofSentAt || variables.proofEmailAttempted
            ? order.fulfillment.proofVersion + 1
            : order.fulfillment.proofVersion,
        proof: null,
        proofSentAt: null,
        nextAutomaticReleaseAt: null,
        quote: null,
        leaseId: null,
        leaseUntil: null,
        lastError: 'Lulu has no tracked shipping for the destination. Preparing a manual proof.',
      });
    }
    const rawSupplierIssue =
      error instanceof Error
        ? {
            LULU_INTERIOR_REJECTED: 'Lulu rejected the interior PDF.',
            LULU_COVER_REJECTED: 'Lulu rejected the cover PDF.',
            LULU_INTERIOR_MISMATCH: 'Lulu reported a different final page count or product.',
            LULU_VALIDATION_ID_MISMATCH: 'Lulu returned an unexpected PDF validation reference.',
            LULU_ADDRESS_CONFIRMATION_REQUIRED:
              'Lulu requires the shipping address to be reviewed.',
          }[error.message]
        : undefined;
    const errorDetail =
      error && typeof error === 'object' && 'detail' in error && typeof error.detail === 'string'
        ? error.detail
        : undefined;
    const supplierIssue =
      rawSupplierIssue && errorDetail ? `${rawSupplierIssue} (${errorDetail})` : rawSupplierIssue;
    if (error instanceof PrintError && error.code === 'unsupported_hardcover') {
      return leaseUpdate(order, leaseId, {
        status: 'held',
        holdReason: error.message,
        leaseId: null,
        leaseUntil: null,
      });
    }
    if (error instanceof Error && error.message === 'LULU_ADDRESS_CONFIRMATION_REQUIRED') {
      return leaseUpdate(order, leaseId, {
        status: 'held',
        holdReason: supplierIssue,
        leaseId: null,
        leaseUntil: null,
      });
    }
    return leaseUpdate(order, leaseId, {
      status:
        supplierIssue || (error instanceof PrintError && error.status < 500)
          ? 'manual_review'
          : 'pending',
      lastError:
        supplierIssue ??
        (error instanceof Error && error.message === 'LULU_VALIDATION_PENDING'
          ? 'Lulu is still validating the proof PDFs. Preparation will retry automatically.'
          : error instanceof PrintError
            ? error.message
            : 'Print proof preparation will retry automatically.'),
      leaseId: null,
      leaseUntil: null,
    });
  }
}

function buildShippingQuote(
  rates: LuluOffers,
  copies: number,
  product: Pick<PrintQuote, 'podPackageId' | 'normalizedPageCount'>,
  preferredLevel?: string,
) {
  const selected = rates.options.find((option) => option.shippingLevel === preferredLevel);
  const options = new Map<string, PrintShippingOffer>();
  for (const option of [rates.cheapest, rates.fastest, selected]) {
    if (option)
      options.set(option.shippingLevel, { ...option, perCopyEur: option.totalEur / copies });
  }
  return quoteSchema.parse({
    ...product,
    ...options.get((selected ?? rates.cheapest).shippingLevel),
    confirmationId: randomUUID(),
    cheapestShippingLevel: rates.cheapest.shippingLevel,
    fastestShippingLevel: rates.fastest?.shippingLevel,
    options: [...options.values()],
  });
}

export async function withPrintTicket(id: string, ticketId: string) {
  const order = await readOrder(id);
  if (order.fulfillment.ticketId !== ticketId) {
    throw new PrintError(
      'print_ticket_mismatch',
      'This ticket is not linked to the print request.',
      404,
    );
  }
  return order;
}

export async function hasPaidOrderForStory(storyId: string, requestedThrough?: Date) {
  const [order] = await db
    .select({ id: printFulfillments.printRequestId })
    .from(printFulfillments)
    .innerJoin(printRequests, eq(printRequests.id, printFulfillments.printRequestId))
    .where(
      and(
        eq(printRequests.storyId, storyId),
        sql`${printRequests.printingOptions}->>'staffProofRevision' is null`,
        sql`${printRequests.printingOptions}->>'adminPrintOrder' is null`,
        requestedThrough
          ? lt(printRequests.requestedAt, new Date(requestedThrough.getTime() + 1))
          : undefined,
      ),
    )
    .limit(1);
  return Boolean(order);
}

// Admin previews are optional. Purchaser email and supplier dispatch keep strict proofLinks.
async function adminProofPreviews(order: Order, proof: PrintProof) {
  if (process.env.NODE_ENV === 'development' && process.env.PRINT_DEV_REMOTE_PREVIEWS === 'true') {
    const row = order.fulfillment;
    try {
      if (!row.ticketId) throw new Error('Unlinked print ticket');
      const { developmentPreviews } = await import('./development-previews');
      return await developmentPreviews({
        ticketId: row.ticketId,
        printRequestId: order.request.id,
        proofVersion: row.proofVersion,
        proofIdentity: proofReviewIdentity(row, proof),
      });
    } catch {
      console.error('[PrintOrder] Development previews unavailable', {
        proofVersion: row.proofVersion,
      });
      return [null, null] as const;
    }
  }
  const input = renderInput(order);
  async function preview(kind: 'interior' | 'cover') {
    try {
      return await signedProofLink(proof[kind], input, kind, duration.preview);
    } catch (error) {
      console.error('[PrintOrder] Admin PDF preview unavailable', {
        kind,
        proofVersion: order.fulfillment.proofVersion,
        reason:
          error instanceof PrintError
            ? error.code
            : error instanceof Error && error.name === 'SigningError'
              ? 'signing_failed'
              : 'preview_failed',
      });
      return null;
    }
  }
  return Promise.all([preview('interior'), preview('cover')]);
}

export async function printOrderView(order: Order) {
  const row = order.fulfillment;
  const original = row.status === 'cancelled' ? null : readCompletedProof(row.proof);
  const proof = original && reviewedProof(row, original);
  const partner = assignmentOf(order);
  const quote = quoteSchema.safeParse(row.quote).data ?? null;
  const edition = readSquareEdition(order.request.printingOptions);
  const [interiorUrl, coverUrl] = proof ? await adminProofPreviews(order, proof) : [null, null];
  const settings = await getPrintSettings();
  const { recipient_tax_id: taxId, ...shippingAddress } = shippingSchema.parse(
    row.shippingSnapshot,
  );
  const review = luluAddressReviewSchema.safeParse(
    (row.shippingSnapshot as { luluAddressReview?: unknown }).luluAddressReview,
  ).data;
  let squareLuluBlockReason: string | undefined;
  if (edition && editable.includes(row.status)) {
    try {
      await authorizeSquareLuluPreparation(order, edition, settings.maxEurPerCopy);
    } catch (error) {
      if (!(error instanceof PrintError)) throw error;
      squareLuluBlockReason = error.message;
    }
  }
  const parsedLuluVendor = row.provider === 'lulu' ? vendorSchema.safeParse(row.vendor) : null;
  const vendor = parsedLuluVendor?.success
    ? {
        ...parsedLuluVendor.data,
        unpaid: parsedLuluVendor.data.status.toUpperCase() === 'UNPAID',
        cancelable: LULU_CANCELABLE_STATUSES.has(parsedLuluVendor.data.status.toUpperCase()),
      }
    : row.vendor;
  const { cancellation, cancellationRequestedAt } = readPrintCancellation(
    order.request.printingOptions,
  );
  const cancelledPayment =
    cancellation && readDirectPrintOrderId(order.request.printingOptions)
      ? await getPurchaserPrintOrder(row.authorId, order.request.id)
      : null;
  return {
    title: printTitle(order),
    partner,
    ...(partner && row.provider === 'manual' && proof?.qaPassed && !proof.qaCriticalCount
      ? { printerEmailDefaults: printerEmailDefaults(order, proof, partner, isStaffProof(order)) }
      : {}),
    automaticPartnerRelease:
      !!settings.automaticPartnerRelease &&
      row.provider === 'manual' &&
      !!partner &&
      !isAdminOrder(order) &&
      !!readProofReview(row) &&
      !requiresGround(order) &&
      !(Array.isArray(row.partnerDispatchHistory) && row.partnerDispatchHistory.length),
    shippingAddress,
    purchaserEmail: isAdminOrder(order)
      ? null
      : (z.object({ email: z.string().email() }).safeParse(row.emailVariables).data?.email ?? null),
    ...(row.provider === 'lulu' &&
    row.status === 'held' &&
    review?.proofVersion === row.proofVersion
      ? { addressReview: review }
      : {}),
    taxIdPresent: Boolean(taxId),
    ...readPrintDeliveryPriority(order.request.printingOptions),
    printRequestId: row.printRequestId,
    ticketId: row.ticketId,
    provider: row.provider,
    status: row.status,
    canCancelBeforeDispatch: canCancelBeforeDispatch({
      requestStatus: order.request.status,
      fulfillmentStatus: row.status,
      vendor: row.vendor,
      luluExternalId: row.luluExternalId,
    }),
    cancellationRequestedAt,
    cancellation,
    cancellationRefund: cancelledPayment?.refund,
    binding: row.binding,
    copies: row.copies,
    proofOnly: isStaffProof(order),
    adminOrder: isAdminOrder(order),
    orderOrigin: isStaffProof(order)
      ? ('staff_proof' as const)
      : isAdminOrder(order)
        ? ('admin_order' as const)
        : ('customer' as const),
    luluConfigured: typeof luluConfigured === 'function' ? luluConfigured() : false,
    squareLuluCustomerApproved: Boolean(approvedSquareSupplier()),
    ...(squareLuluBlockReason && { squareLuluBlockReason }),
    proofVersion: row.proofVersion,
    review: getPrintProofReview(row),
    automaticReleaseQueued: settings.automaticLuluRelease && row.nextAutomaticReleaseAt != null,
    reviewIssues: Object.entries(readProofReviewIssues(row.proofReviewIssues)).map(
      ([id, issue]) => ({ id, ...issue }),
    ),
    ...(edition
      ? {
          squareEdition: {
            revision: edition.premiumBook.revision,
            manifest: edition.premiumBook.manifest,
            pageCount: edition.pageCount,
            podPackageId: edition.podPackageId,
            luluEnvironment: edition.luluEnvironment,
          },
        }
      : {}),
    proof: proof && {
      pageCount: proof.pageCount,
      sourcePageCount: proof.sourcePageCount,
      normalizedPageCount: proof.normalizedPageCount,
      addedBlankPages: proof.addedBlankPages,
      coverDimensions: proof.coverDimensions,
      podPackageId: proof.podPackageId,
      proofIdentity: proofReviewIdentity(row, proof),
      findings: proof.findings,
      correction: proof.correction,
      layoutAccepted: original ? acceptedLayout(row, original) : undefined,
      canAcceptLayout: canReviewLayout(order, proof) && editorialOnly(proof),
      canForceAcceptLayout: canForceReviewLayout(order, original, proof),
      canRecheckLayout: canReviewLayout(order, proof) && canRecheckManuscript(proof),
      canFixLayout: canReviewLayout(order, proof) && canCorrect(proof),
      qaPassed: proof.qaPassed && !proof.qaCriticalCount,
      issues: proof.issues,
      sentAt: row.proofSentAt,
      supplierValidated: row.provider === 'lulu' && isReadyLuluProof(proof, edition, quote),
      interiorUrl,
      coverUrl,
    },
    holdReason: row.holdReason,
    quote: row.quote,
    vendor,
    lastError: row.lastError,
    maxEurPerCopy: settings.maxEurPerCopy,
  };
}

function canReviewLayout(order: Order, proof: CompletedProof) {
  const row = order.fulfillment;
  return (
    order.request.status === 'requested' &&
    row.status === 'manual_review' &&
    !readPrintCancellation(order.request.printingOptions).cancellationRequestedAt &&
    !row.vendor &&
    !row.luluExternalId &&
    !row.holdReason &&
    !row.leaseId &&
    !row.proofSentAt &&
    !proof.qaPassed &&
    !readSquareEdition(order.request.printingOptions)
  );
}

function canForceReviewLayout(
  order: Order,
  original: CompletedProof | null,
  proof: CompletedProof,
) {
  const row = order.fulfillment;
  return (
    canReviewLayout(order, proof) &&
    !readProofReview(row) &&
    !row.approvedAt &&
    !!original &&
    canForceAcceptMissingContent(original) &&
    canForceAcceptMissingContent(proof)
  );
}
function canCorrect(proof: CompletedProof) {
  if (proof.correction || proof.findings)
    return !!proof.correction?.available && editorialOnly(proof);
  return (
    proof.issues.includes('chapter_sparse_last_page') &&
    proof.issues.every((c) => c === 'chapter_sparse_last_page' || c === 'image_below_300_ppi')
  );
}

function canRecheckManuscript(proof: CompletedProof) {
  const critical = proof.findings?.filter(({ severity }) => severity === 'critical') ?? [];
  return (
    critical.length > 0 &&
    proof.qaCriticalCount === critical.length &&
    critical.every(({ code }) => code === manuscriptMissingCode)
  );
}

type ExpectedLayoutProof = { proofVersion: number; proofIdentity: string };

function requireCurrentLayoutProof(order: Order, expected: ExpectedLayoutProof) {
  const row = order.fulfillment;
  const original = readCompletedProof(row.proof);
  const proof = reviewedProof(row);
  if (
    !original ||
    !proof ||
    !canReviewLayout(order, proof) ||
    row.proofVersion !== expected.proofVersion ||
    proofReviewIdentity(row, proof) !== expected.proofIdentity
  )
    throw new PrintError(
      'layout_unavailable',
      'Reload the current proof before reviewing its layout.',
    );
  return { original, proof };
}

function resumeReviewedProof(order: Order, proof: CompletedProof): Changes {
  let resume: unknown = proof;
  if (order.fulfillment.provider === 'lulu') {
    if (
      !proof.podPackageId ||
      !proof.coverDimensions ||
      !proof.normalizedPageCount ||
      !proof.interiorValidationId
    )
      throw new PrintError('print_validation_missing', 'Prepare a validated interior first.');
    resume = {
      luluPreparation: {
        podPackageId: proof.podPackageId,
        interior: proof.interior,
        pageCount: proof.pageCount,
        interiorValidationId: proof.interiorValidationId,
        coverParameters: {
          pageCount: proof.normalizedPageCount,
          dimensions: proof.coverDimensions,
        },
        renderedProof: proof,
      },
    };
  }
  return { status: 'pending', lastError: null, proof: resume, quote: null };
}

export async function recheckLayout(order: Order, expected: ExpectedLayoutProof, actor: string) {
  const row = order.fulfillment;
  const { original, proof } = requireCurrentLayoutProof(order, expected);
  if (!canRecheckManuscript(proof))
    throw new PrintError(
      'layout_recheck_unavailable',
      'This proof has no eligible manuscript check.',
    );
  const input = renderInput(order);
  const rechecked = await recheckOrderProof(
    input,
    proof.coverDimensions,
    proof.normalizedPageCount === proof.pageCount ? undefined : proof.normalizedPageCount,
  );
  if (
    proof.pageCount !== rechecked.pageCount ||
    !sameProofAsset(proof.interior, rechecked.interior) ||
    !sameProofAsset(proof.cover, rechecked.cover)
  ) {
    throw new PrintError(
      'print_proof_mismatch',
      'The checked files do not match the current proof.',
    );
  }
  if (
    !rechecked.findings ||
    rechecked.qaCriticalCount !== 0 ||
    rechecked.findings.some(
      ({ severity, code }) =>
        severity === 'critical' ||
        code === manuscriptMissingCode ||
        !proof.findings?.some((finding) => finding.code === code && finding.severity === severity),
    ) ||
    rechecked.issues.some(
      (code) => !rechecked.findings?.some((finding) => finding.code === code),
    ) ||
    (!rechecked.qaPassed && !rechecked.findings.length)
  ) {
    throw new PrintError(
      'print_manuscript_unverified',
      'The current proof still has a blocking defect.',
      422,
    );
  }
  // SGW checks the frozen source and reads both pinned PDFs in recheck-only mode.
  const layoutReviews = {
    ...(row.layoutReviews as object),
    [row.proofVersion]: {
      ...layoutReviewEntry(row),
      manuscriptRecheck: {
        ...expected,
        actor,
        checkedAt: new Date().toISOString(),
        runId: row.runId,
      },
    },
  };
  return editableUpdate(order, {
    layoutReviews,
    ...(withManuscriptRecheck({ ...row, layoutReviews }, original).qaPassed &&
      resumeReviewedProof(order, original)),
  });
}

export async function reviewLayout(
  order: Order,
  expected: ExpectedLayoutProof,
  actor: string,
  fix: boolean,
) {
  const row = order.fulfillment;
  const { original, proof } = requireCurrentLayoutProof(order, expected);
  if (fix) {
    if (!canCorrect(proof))
      throw new PrintError('layout_exhausted', 'There is no new correction to try.');
    await Promise.all([
      verifyProofFile(proof.interior, renderInput(order), 'interior'),
      verifyProofFile(proof.cover, renderInput(order), 'cover'),
    ]);
    return editableUpdate(order, { ...proofRevisionChanges(order), priorSourceRunId: row.runId });
  }
  if (!editorialOnly(proof))
    throw new PrintError('layout_blocked', 'This proof has a blocking defect.');
  return acceptReviewedLayout(order, original, proof, actor);
}

export async function forceAcceptLayout(
  order: Order,
  expected: ExpectedLayoutProof,
  actor: string,
  confirmation: z.infer<typeof forceLayoutConfirmationSchema>,
) {
  const { original, proof } = requireCurrentLayoutProof(order, expected);
  if (!canForceReviewLayout(order, original, proof))
    throw new PrintError('layout_blocked', 'This proof has a blocking defect.');
  return acceptReviewedLayout(
    order,
    original,
    proof,
    actor,
    forceLayoutConfirmationSchema.parse(confirmation),
  );
}

async function acceptReviewedLayout(
  order: Order,
  original: CompletedProof,
  proof: CompletedProof,
  actor: string,
  force?: z.infer<typeof forceLayoutConfirmationSchema>,
) {
  const row = order.fulfillment;
  await Promise.all([
    verifyProofFile(proof.interior, renderInput(order), 'interior'),
    verifyProofFile(proof.cover, renderInput(order), 'cover'),
  ]);
  const acceptance = {
    manuscriptRecheck: layoutReviewEntry(row)?.manuscriptRecheck,
    proofVersion: row.proofVersion,
    proofIdentity: proofReviewIdentity(row, proof),
    actor,
    acceptedAt: new Date().toISOString(),
    runId: row.runId,
    interior: proof.interior,
    cover: proof.cover,
    findings: proof.findings,
    ...(force && {
      ...force,
      method: 'forced',
      qaCriticalCount: proof.qaCriticalCount,
      issues: proof.issues,
    }),
  };
  return editableUpdate(order, {
    ...resumeReviewedProof(order, original),
    layoutReviews: { ...(row.layoutReviews as object), [row.proofVersion]: acceptance },
  });
}

export async function queuePrintPreparation(order: Order) {
  if (order.fulfillment.status === 'preparing' || order.fulfillment.status === 'pending')
    return order;
  requireEditable(order);
  const row = order.fulfillment;
  if (row.holdReason) return order;
  const edition = readSquareEdition(order.request.printingOptions);
  const exhausted = emailVariablesSchema.safeParse(row.emailVariables).data?.proofEmailExhausted;
  if (row.status === 'manual_review' && reviewedProof(row)?.qaPassed === false) return order;
  const requiresRevision =
    exhausted ||
    (row.status === 'proof_ready' &&
      row.provider === 'lulu' &&
      !isReadyLuluProof(
        reviewedProof(row),
        edition,
        quoteSchema.safeParse(row.quote).data ?? null,
      ));
  if (row.status === 'proof_ready' && !requiresRevision) return order;
  const changes = requiresRevision
    ? proofRevisionChanges(order)
    : { status: 'pending', lastError: null };
  try {
    return await editableUpdate(order, changes);
  } catch (error) {
    if (!(error instanceof PrintError) || error.code !== 'stale_print_attempt') throw error;
    const current = await readOrder(order.request.id);
    const latest = current.fulfillment;
    if (
      latest.proofVersion === (changes.proofVersion ?? row.proofVersion) &&
      latest.provider === row.provider &&
      !latest.holdReason &&
      ['pending', 'preparing', 'proof_ready'].includes(latest.status)
    )
      return current;
    throw error;
  }
}

export async function preparePrintOrderNow(order: Order) {
  const queued = await queuePrintPreparation(order);
  return processPrintProof(queued.request.id);
}

export async function setPrintHold(order: Order, reason: string | null) {
  requireEditable(order);
  if (!reason && readPrintCancellation(order.request.printingOptions).cancellationRequestedAt)
    throw new PrintError(
      'print_cancellation_requested',
      'The purchaser requested cancellation. Review and cancel this order before dispatch.',
      409,
    );
  const row = order.fulfillment;
  const edition = readSquareEdition(order.request.printingOptions);
  const proof = reviewedProof(row);
  const review = readProofReview(row);
  const variables = emailVariablesSchema.safeParse(row.emailVariables).data;
  const plan = variables?.proofReviewPlan;
  const disputed =
    review?.objectedAt ||
    (plan?.proofVersion === row.proofVersion && plan.objectedAt) ||
    Object.values(readProofReviewIssues(row.proofReviewIssues)).some(
      (issue) => issue.proofVersion === row.proofVersion && issue.urgency === 'hold',
    );
  if (!reason && disputed) {
    throw new PrintError(
      'disputed_proof_requires_revision',
      'Revise the disputed proof and send a new copy for review.',
    );
  }
  const proofReady =
    proof?.qaPassed &&
    proof.qaCriticalCount === 0 &&
    (row.proofSentAt || isAdminOrder(order)) &&
    (row.provider === 'manual' ||
      isReadyLuluProof(proof, edition, quoteSchema.safeParse(row.quote).data ?? null));
  const unheldStatus = variables?.proofEmailExhausted
    ? 'manual_review'
    : proofReady
      ? 'proof_ready'
      : 'pending';
  return editableUpdate(order, {
    holdReason: reason,
    status: reason ? 'held' : unheldStatus,
    nextAutomaticReleaseAt: null,
  });
}

const replyHoldReasons = {
  objection: 'The purchaser reported a problem with this proof. Review the reply before release.',
  cancellation: 'The purchaser requested cancellation. Review the request before release.',
  address_correction: 'The purchaser requested an address correction. Review it before release.',
};

type ProofReply = {
  proofVersion: number;
  senderEmail: string;
  messageId: string;
  receivedAt: string;
  disposition: 'approval' | keyof typeof replyHoldReasons;
};

type ReplyTriageReason =
  | 'purchaser_mismatch'
  | 'order_not_customer'
  | 'proof_changed'
  | 'proof_not_sent'
  | 'reply_before_proof'
  | 'reply_before_order'
  | 'fulfillment_locked'
  | 'order_changed'
  | 'message_conflict';

function replyTriage(reason: ReplyTriageReason, proofVersion?: number) {
  return { outcome: 'triage' as const, reason, proofVersion };
}

function proofReplyDigest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

type PurchaserDecision = {
  printRequestId: string;
  authorId: string;
  proofVersion: number;
  decision: 'approve' | 'object';
  reason?: string;
};

export async function recordPurchaserPrintProofDecision(input: PurchaserDecision) {
  if (!(await hasPurchaserPrintPayment(input.authorId, input.printRequestId))) {
    throw new PrintError('print_order_not_found', 'The print request was not found.', 404);
  }
  const reason = input.reason?.trim() ?? '';
  if (input.decision === 'object' && (!reason || reason.length > 2000)) {
    throw new PrintError(
      'proof_review_invalid_reason',
      'Describe the problem in up to 2,000 characters.',
      400,
    );
  }
  let order = await readOrder(input.printRequestId);
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await applyPurchaserPrintDecision(order, input, reason);
    } catch (error) {
      if (!(error instanceof PrintError) || error.code !== 'stale_print_attempt') throw error;
      order = await readOrder(input.printRequestId);
    }
  }
  throw new PrintError('stale_print_attempt', 'The print order changed. Reload it and try again.');
}

async function applyPurchaserPrintDecision(order: Order, input: PurchaserDecision, reason: string) {
  const row = order.fulfillment;
  const unavailable = () =>
    new PrintError('proof_review_unavailable', 'This proof is unavailable for that action.', 409);
  if (
    order.request.authorId !== input.authorId ||
    row.authorId !== input.authorId ||
    isAdminOrder(order)
  ) {
    throw new PrintError('print_order_not_found', 'The print request was not found.', 404);
  }
  const review = readProofReview(row, input.proofVersion);
  const proof = reviewedProof(row);
  const current = row.proofVersion === input.proofVersion;
  const now = new Date();
  const editableOrder =
    order.request.status === 'requested' &&
    editable.includes(row.status) &&
    !row.vendor &&
    !row.leaseId;
  if (input.decision === 'approve') {
    if (!current) return { status: 'stale_version' as const };
    if (!proof || !review || review.proofIdentity !== proofReviewIdentity(row, proof))
      throw unavailable();
    if (review.objectedAt) throw unavailable();
    if (review.approvedAt) return { status: 'approved' as const };
    if (!editableOrder || row.status !== 'proof_ready' || row.holdReason) throw unavailable();
    await editableUpdate(order, {
      proofReviews: {
        ...(row.proofReviews as object),
        [row.proofVersion]: { ...review, approvedAt: now.toISOString() },
      },
      nextAutomaticReleaseAt: row.nextAutomaticReleaseAt ? now : null,
    });
    return { status: 'approved' as const };
  }

  if (!review && !(current && row.proofSentAt && proof)) throw unavailable();
  const key = proofReplyDigest(JSON.stringify([input.proofVersion, reason]));
  const prior = readProofReviewIssues(row.proofReviewIssues)[key];
  const urgency = current ? (editableOrder ? 'hold' : 'urgent_review') : 'stale_version';
  if (current && row.leaseId) throw unavailable();
  const issue: ProofReviewIssue = {
    proofVersion: input.proofVersion,
    reason,
    urgency,
    reportedAt: now.toISOString(),
  };
  const issueUpdate = sql`coalesce(${printFulfillments.proofReviewIssues}, '{}'::jsonb) || ${JSON.stringify({ [key]: issue })}::jsonb`;
  if (!prior && urgency === 'hold') {
    await editableUpdate(order, {
      status: 'held',
      holdReason: row.holdReason ?? replyHoldReasons.objection,
      nextAutomaticReleaseAt: null,
      proofReviewIssues: issueUpdate,
      ...(review && {
        proofReviews: {
          ...(row.proofReviews as object),
          [row.proofVersion]: {
            ...review,
            objectedAt: now.toISOString(),
          },
        },
      }),
    });
  } else if (!prior) {
    // A report after reservation must not race the supplier receipt's state update.
    await db
      .update(printFulfillments)
      .set({ proofReviewIssues: issueUpdate })
      .where(
        and(
          eq(printFulfillments.printRequestId, input.printRequestId),
          sql`not (${printFulfillments.proofReviewIssues} ? ${key})`,
        ),
      );
  }
  const recordedUrgency = prior?.urgency ?? urgency;
  return { status: recordedUrgency === 'hold' ? ('held' as const) : recordedUrgency };
}

export async function resolvePrintProofIssue(order: Order, issueId: string) {
  const issue = readProofReviewIssues(order.fulfillment.proofReviewIssues)[issueId];
  if (!issue) throw new PrintError('proof_issue_not_found', 'The proof issue was not found.', 404);
  if (!issue.resolvedAt) {
    const update = JSON.stringify({
      [issueId]: { ...issue, resolvedAt: new Date().toISOString() },
    });
    await db
      .update(printFulfillments)
      .set({ proofReviewIssues: sql`${printFulfillments.proofReviewIssues} || ${update}::jsonb` })
      .where(
        and(
          eq(printFulfillments.printRequestId, order.request.id),
          sql`${printFulfillments.proofReviewIssues}->${issueId}->>'resolvedAt' is null`,
        ),
      );
  }
  return readOrder(order.request.id);
}

type ProofReplyResult =
  | ReturnType<typeof replyTriage>
  | {
      outcome: 'hold_applied' | 'already_held' | 'evidence_only';
      proofVersion: number;
      duplicate?: true;
    };

export async function recordPrintProofReply(
  order: Order,
  reply: ProofReply,
  attempt = 0,
): Promise<ProofReplyResult> {
  const { fulfillment: row, request } = order;
  const variables = emailVariablesSchema.safeParse(row.emailVariables).data;
  if (isAdminOrder(order) || row.authorId !== request.authorId) {
    return replyTriage('order_not_customer');
  }
  const sender = reply.senderEmail.toLowerCase();
  if (!variables || sender !== variables.email.toLowerCase()) {
    return replyTriage('purchaser_mismatch');
  }
  if (!(await hasPurchaserPrintPayment(request.authorId, request.id))) {
    return replyTriage('order_not_customer');
  }
  const receivedAt = new Date(reply.receivedAt);
  const key = proofReplyDigest(reply.messageId);
  const fingerprint = proofReplyDigest(
    JSON.stringify([sender, receivedAt.toISOString(), reply.disposition, reply.proofVersion]),
  );
  const receipts = variables.proofReplyReceipts ?? {};
  const existing = receipts[key];
  if (existing) {
    return existing.fingerprint === fingerprint
      ? { outcome: existing.outcome, proofVersion: existing.proofVersion, duplicate: true }
      : replyTriage('message_conflict');
  }

  if (row.proofVersion !== reply.proofVersion) {
    return replyTriage('proof_changed', row.proofVersion);
  }
  const plan =
    variables.proofReviewPlan?.proofVersion === row.proofVersion
      ? variables.proofReviewPlan
      : undefined;
  const attemptedProofObjection =
    reply.disposition === 'objection' &&
    plan &&
    receivedAt.getTime() >= Date.parse(plan.attemptedAt) &&
    reviewedProof(row);
  const preparationLease =
    attemptedProofObjection && row.status === 'preparing' ? row.leaseId : null;
  if (
    request.status !== 'requested' ||
    (!editable.includes(row.status) && !preparationLease) ||
    row.vendor ||
    (row.leaseId && !preparationLease)
  ) {
    return replyTriage('fulfillment_locked', row.proofVersion);
  }
  if (
    (reply.disposition === 'approval' || reply.disposition === 'objection') &&
    !attemptedProofObjection
  ) {
    if (!row.proofSentAt || !reviewedProof(row)) {
      return replyTriage('proof_not_sent', row.proofVersion);
    }
    if (receivedAt < row.proofSentAt) {
      return replyTriage('reply_before_proof', row.proofVersion);
    }
  } else if (receivedAt < request.requestedAt) {
    return replyTriage('reply_before_order', row.proofVersion);
  }
  if (reply.disposition === 'approval') {
    return { outcome: 'evidence_only' as const, proofVersion: row.proofVersion };
  }

  const outcome = row.status === 'held' ? 'already_held' : 'hold_applied';
  const receipt = { fingerprint, outcome, proofVersion: row.proofVersion } as const;
  const review = reply.disposition === 'objection' ? readProofReview(row) : undefined;
  try {
    await editableUpdate(
      order,
      {
        status: 'held',
        holdReason: row.holdReason || replyHoldReasons[reply.disposition],
        nextAutomaticReleaseAt: null,
        ...(review && {
          proofReviews: {
            ...(row.proofReviews as object),
            [row.proofVersion]: { ...review, objectedAt: receivedAt.toISOString() },
          },
        }),
        ...(preparationLease && { leaseId: null, leaseUntil: null }),
        emailVariables: {
          ...variables,
          ...(reply.disposition === 'objection' &&
            plan && {
              proofReviewPlan: { ...plan, objectedAt: receivedAt.toISOString() },
            }),
          proofReplyReceipts: { ...receipts, [key]: receipt },
        },
      },
      db,
      preparationLease ?? undefined,
    );
  } catch (error) {
    if (!(error instanceof PrintError) || error.code !== 'stale_print_attempt') throw error;
    const current = await readOrder(request.id);
    const latest = current.fulfillment;
    if (latest.ticketId !== row.ticketId) return replyTriage('order_changed');
    const recorded = emailVariablesSchema.safeParse(latest.emailVariables).data
      ?.proofReplyReceipts?.[key];
    if (recorded) {
      return recorded.fingerprint === fingerprint
        ? { outcome: recorded.outcome, proofVersion: recorded.proofVersion, duplicate: true }
        : replyTriage('message_conflict');
    }
    if (latest.proofVersion !== row.proofVersion) {
      return replyTriage('proof_changed', latest.proofVersion);
    }
    if (attemptedProofObjection && attempt < 2) {
      return recordPrintProofReply(current, reply, attempt + 1);
    }
    if (
      current.request.status !== 'requested' ||
      !editable.includes(latest.status) ||
      latest.vendor ||
      latest.leaseId
    ) {
      return replyTriage('fulfillment_locked', latest.proofVersion);
    }
    return replyTriage('order_changed', latest.proofVersion);
  }
  return { outcome, proofVersion: row.proofVersion };
}

function proofRevisionChanges(order: Order): Changes {
  const row = order.fulfillment;
  const variables = emailVariablesSchema.parse(row.emailVariables);
  return {
    emailVariables: {
      ...variables,
      previousProofMayHaveSent:
        variables.previousProofMayHaveSent ||
        variables.proofEmailAttempted ||
        Boolean(row.proofSentAt),
      proofEmailAttempted: false,
      proofEmailExhausted: undefined,
      proofReviewPlan: undefined,
    },
    priorSourceRunId: null,
    proofVersion: row.proofVersion + 1,
    printerAssignment: row.provider === 'manual' ? row.printerAssignment : null,
    runId: randomUUID(),
    proof: null,
    proofSentAt: null,
    nextAutomaticReleaseAt: null,
    quote: null,
    approvedAt: null,
    approvedBy: null,
    lastError: null,
    status: row.holdReason ? 'held' : 'pending',
  };
}

export async function revisePrintProof(order: Order, provider?: PrintProvider) {
  requireEditable(order);
  const row = order.fulfillment;
  const chosen = provider ?? providerSchema.parse(row.provider);
  if (requiresGround(order) && chosen !== 'lulu') {
    throw new PrintError('faster_delivery_required', 'This order requires Lulu Ground delivery.');
  }
  const edition = readSquareEdition(order.request.printingOptions);
  if (edition) {
    if (
      !provider &&
      !isAdminOrder(order) &&
      row.status === 'proof_ready' &&
      row.proofSentAt &&
      !row.holdReason &&
      !row.vendor &&
      !readProofReview(row) &&
      reviewedProof(row)?.qaPassed &&
      !readPrintCancellation(order.request.printingOptions).cancellationRequestedAt &&
      !Object.values(readProofReviewIssues(row.proofReviewIssues)).some(
        (issue) => issue.proofVersion === row.proofVersion && !issue.resolvedAt,
      )
    ) {
      // Legacy square orders can reissue their pinned edition for a first verifiable review.
      return editableUpdate(order, proofRevisionChanges(order));
    }
    if (!provider)
      throw new PrintError(
        'square_revision_required',
        'Bind a published correction to this square order while it is on hold.',
      );
    if (chosen === 'manual') {
      return chosen === row.provider
        ? order
        : editableUpdate(order, {
            ...proofRevisionChanges(order),
            printerAssignment: null,
            provider: chosen,
          });
    }

    const supplier = await authorizeSquareLuluPreparation(
      order,
      edition,
      (await getPrintSettings()).maxEurPerCopy,
    );
    if (chosen === row.provider) return order;
    return db.transaction(async (tx) => {
      const next = await editableUpdate(
        order,
        {
          ...proofRevisionChanges(order),
          printerAssignment: null,
          provider: chosen,
        },
        tx,
      );
      const [request] = await tx
        .update(printRequests)
        .set({
          printingOptions: {
            ...(order.request.printingOptions as Record<string, unknown>),
            premiumEdition: { ...edition, ...supplier },
          },
          updatedAt: next.fulfillment.updatedAt,
        })
        .where(eq(printRequests.id, order.request.id))
        .returning();
      return { ...next, request };
    });
  }
  if (provider && chosen === row.provider) return order;
  if (chosen === 'lulu') {
    luluPackageId(bindingSchema.parse(row.binding));
    validateLuluShipping(shippingSchema.parse(row.shippingSnapshot));
  }
  return editableUpdate(order, {
    ...proofRevisionChanges(order),
    printerAssignment: chosen === row.provider ? row.printerAssignment : null,
    provider: chosen,
  });
}

export async function correctSquareEdition(
  order: Order,
  input: { expectedRevision: string; correctedRevision: string; reason: string },
  actor: string,
) {
  requireEditable(order);
  const row = order.fulfillment;
  const edition = readSquareEdition(order.request.printingOptions);
  if (!edition || isStaffProof(order) || row.status !== 'held' || !row.holdReason || row.vendor)
    throw new PrintError(
      'square_correction_not_ready',
      'Place the square order on hold before binding a correction.',
    );
  if (
    input.expectedRevision !== edition.premiumBook.revision ||
    input.correctedRevision === input.expectedRevision
  )
    throw new PrintError(
      'square_correction_stale',
      'Select a new correction for this order’s current edition.',
    );

  return db.transaction(async (tx) => {
    const [story] = await tx
      .select({ storyId: stories.storyId, authorId: stories.authorId, features: stories.features })
      .from(stories)
      .where(and(eq(stories.storyId, order.request.storyId), eq(stories.status, 'published')))
      .for('share');
    const corrected =
      story &&
      (await getPublishedSquareEdition(
        story,
        edition.luluEnvironment && edition.podPackageId
          ? { luluEnvironment: edition.luluEnvironment, podPackageId: edition.podPackageId }
          : null,
      ));
    if (
      !corrected ||
      corrected.edition.premiumBook.revision !== input.correctedRevision ||
      corrected.manifest.previousRevision !== input.expectedRevision
    )
      throw new PrintError(
        'square_correction_stale',
        'The published correction does not follow this order’s current edition.',
      );
    if (corrected.manifest.format.pageCount !== (edition.manuscriptPageCount ?? edition.pageCount))
      throw new PrintError(
        'square_correction_page_count_changed',
        `The correction must keep the order’s ${edition.manuscriptPageCount ?? edition.pageCount}-page format.`,
      );

    const printingOptions = order.request.printingOptions as {
      premiumEdition: typeof edition;
      premiumRevisionHistory?: unknown[];
    };
    const next = await editableUpdate(order, proofRevisionChanges(order), tx);
    const [request] = await tx
      .update(printRequests)
      .set({
        printingOptions: {
          ...printingOptions,
          premiumEdition: corrected.edition,
          premiumRevisionHistory: [
            ...(printingOptions.premiumRevisionHistory ?? []),
            {
              previousEdition: edition,
              replacementRevision: corrected.edition.premiumBook.revision,
              previousProofVersion: row.proofVersion,
              previousProof: row.proof,
              previousProofSentAt: row.proofSentAt?.toISOString() ?? null,
              previousQuote: row.quote,
              actor,
              reason: input.reason,
              correctedAt: next.fulfillment.updatedAt.toISOString(),
            },
          ],
        },
        updatedAt: next.fulfillment.updatedAt,
      })
      .where(eq(printRequests.id, order.request.id))
      .returning();
    return { ...next, request };
  });
}

type ShippingQuoteVersion = { confirmationId: string; proofVersion: number };

function editableShippingQuote(order: Order, input: ShippingQuoteVersion) {
  const row = order.fulfillment;
  const quote = quoteSchema.nullable().parse(row.quote);
  const proof = reviewedProof(row);
  const edition = readSquareEdition(order.request.printingOptions);
  if (
    row.provider !== 'lulu' ||
    row.status !== 'proof_ready' ||
    row.holdReason ||
    row.leaseId ||
    row.vendor ||
    !proof?.qaPassed ||
    proof.qaCriticalCount > 0 ||
    !quote ||
    !isReadyLuluProof(proof, edition, quote) ||
    row.proofVersion !== input.proofVersion ||
    quote.confirmationId !== input.confirmationId
  ) {
    throw new PrintError(
      'stale_print_quote',
      'Reload the ticket to review the current shipping quote.',
    );
  }
  return { quote, proof };
}

export async function selectPrintShipping(
  order: Order,
  input: ShippingQuoteVersion & { shippingLevel: string },
) {
  const { quote } = editableShippingQuote(order, input);
  if (requiresGround(order) && input.shippingLevel !== fasterLuluShippingLevel) {
    throw new PrintError(
      'faster_delivery_required',
      'The purchaser paid for Lulu Ground delivery.',
    );
  }
  const selected = quote.options?.find(
    ({ shippingLevel }) => shippingLevel === input.shippingLevel,
  );
  if (!selected) {
    throw new PrintError(
      'print_shipping_unavailable',
      'Refresh the quote and choose an available shipping service.',
    );
  }
  if (selected.shippingLevel === quote.shippingLevel) return order;
  return editableUpdate(order, {
    nextAutomaticReleaseAt: null,
    quote: quoteSchema.parse({
      ...selected,
      confirmationId: randomUUID(),
      podPackageId: quote.podPackageId,
      normalizedPageCount: quote.normalizedPageCount,
      options: quote.options,
      cheapestShippingLevel: quote.cheapestShippingLevel,
      fastestShippingLevel: quote.fastestShippingLevel,
    }),
    lastError: null,
  });
}

function requireCurrentLuluProduct(
  order: Order,
  quote: PrintQuote,
  edition: PremiumSquareEdition | null,
) {
  const packageId = edition
    ? requireSquareSupplier(edition)
    : luluPackageId(bindingSchema.parse(order.fulfillment.binding));
  if (quote.podPackageId !== packageId) {
    throw new PrintError(
      'lulu_print_profile_changed',
      'Prepare a new proof for the configured Lulu product.',
    );
  }
}

async function currentLuluQuote(
  order: Order,
  proof: CompletedProof,
  quote: PrintQuote,
  shippingAddress: PrintShippingAddress,
  automatic = false,
) {
  const pageCount = proof.normalizedPageCount ?? proof.pageCount;
  try {
    const fresh = await quoteLuluOrderOptions({
      shippingAddress,
      copies: order.fulfillment.copies,
      podPackageId: quote.podPackageId,
      pageCount,
    });
    const paidUpgrade = requiresGround(order);
    if (paidUpgrade) requireGroundOffer(fresh);
    const keepSelection =
      quote.options && (!automatic || quote.shippingLevel !== quote.cheapestShippingLevel);
    return {
      quote: buildShippingQuote(
        fresh,
        order.fulfillment.copies,
        { podPackageId: quote.podPackageId, normalizedPageCount: pageCount },
        paidUpgrade ? fasterLuluShippingLevel : keepSelection ? quote.shippingLevel : undefined,
      ),
    };
  } catch (error) {
    if (error instanceof PrintError && error.code === 'faster_delivery_unavailable') {
      return {
        order: await editableUpdate(order, {
          status: 'held',
          quote: null,
          nextAutomaticReleaseAt: null,
          holdReason: error.message,
        }),
      };
    }
    if (error instanceof LuluAddressReviewError) {
      return { order: await editableUpdate(order, addressReviewHold(order, error)) };
    }
    if (
      error instanceof Error &&
      ['LULU_ADDRESS_CONFIRMATION_REQUIRED', 'LULU_NO_TRACKED_SHIPPING'].includes(error.message)
    ) {
      return {
        order: await editableUpdate(order, {
          status: 'held',
          quote: null,
          nextAutomaticReleaseAt: null,
          holdReason:
            'Lulu shipping changed. Review the address and available fulfillment before releasing.',
        }),
      };
    }
    throw error;
  }
}

export async function refreshPrintShipping(order: Order, input: ShippingQuoteVersion) {
  const { quote, proof } = editableShippingQuote(order, input);
  const edition = readSquareEdition(order.request.printingOptions);
  requireCurrentLuluProduct(order, quote, edition);
  if (edition) {
    await authorizeSquareLuluPreparation(order, edition, (await getPrintSettings()).maxEurPerCopy);
  }
  const shippingAddress = validateLuluShipping(
    shippingSchema.parse(order.fulfillment.shippingSnapshot),
  );
  const current = await currentLuluQuote(order, proof, quote, shippingAddress);
  if (current.order) return current.order;
  return editableUpdate(order, {
    ...(!requiresGround(order) &&
      !sameReviewedShipping(quote, current.quote, true) && { nextAutomaticReleaseAt: null }),
    quote: current.quote,
    lastError:
      quote.options && current.quote.shippingLevel !== quote.shippingLevel
        ? 'The selected Lulu service is unavailable. Review the current options and confirm a service.'
        : null,
  });
}

function shippingPremiumCents(quote: PrintQuote) {
  const cheapest = quote.options?.find(
    ({ shippingLevel }) => shippingLevel === quote.cheapestShippingLevel,
  );
  if (cheapest) return Math.round(quote.totalEur * 100) - Math.round(cheapest.totalEur * 100);
}

function sameReviewedShipping(approved: PrintQuote, current: PrintQuote, allowDateDrift = false) {
  return (
    Boolean(approved.options) &&
    approved.shippingLevel === current.shippingLevel &&
    (approved.normalizedPageCount ?? current.normalizedPageCount) === current.normalizedPageCount &&
    approved.totalEur === current.totalEur &&
    shippingPremiumCents(approved) === shippingPremiumCents(current) &&
    approved.printCostExclTaxEur === current.printCostExclTaxEur &&
    approved.shippingCostExclTaxEur === current.shippingCostExclTaxEur &&
    approved.totalTaxEur === current.totalTaxEur &&
    (allowDateDrift ||
      (approved.estimatedArrival?.earliest === current.estimatedArrival?.earliest &&
        approved.estimatedArrival?.latest === current.estimatedArrival?.latest))
  );
}

export function requirePaidProofReview(
  order: Order,
  proof: CompletedProof,
  release: 'standard' | 'automatic_lulu' | 'urgent_local' = 'standard',
) {
  if (isAdminOrder(order)) return;
  const row = order.fulfillment;
  const review = readProofReview(row);
  if (
    !review ||
    readPrintCancellation(order.request.printingOptions).cancellationRequestedAt ||
    Object.values(readProofReviewIssues(row.proofReviewIssues)).some(
      (issue) =>
        issue.proofVersion === row.proofVersion &&
        !issue.resolvedAt &&
        issue.urgency !== 'stale_version',
    ) ||
    review.proofIdentity !== proofReviewIdentity(row, proof) ||
    row.proofSentAt?.getTime() !== Date.parse(review.sentAt) ||
    (release === 'automatic_lulu' && (!review.automaticLuluRelease || !row.nextAutomaticReleaseAt))
  ) {
    throw new PrintError(
      'proof_review_unavailable',
      'Confirm delivery of the current proof before release.',
    );
  }
  const status = getPrintProofReview(row).status;
  if (release === 'urgent_local' && status !== 'objection') {
    if (status === 'awaiting_response') return status;
    throw new PrintError(
      'urgent_print_unavailable',
      'Urgent dispatch requires an active purchaser review window.',
    );
  }
  if (status !== 'approved' && status !== 'window_ended') {
    throw new PrintError(
      'proof_review_pending',
      status === 'objection'
        ? 'Resolve the purchaser’s objection before release.'
        : 'Wait for purchaser approval or for their review window to end.',
    );
  }
  return status;
}

const proofEmailBounceHold =
  'The purchaser’s proof email address has a recorded bounce. Verify delivery before release.';

async function holdForProofEmailBounce(
  order: Order,
  reviewStatus: ReturnType<typeof requirePaidProofReview>,
  tx: Pick<typeof db, 'select' | 'update'>,
) {
  if (reviewStatus !== 'window_ended' && reviewStatus !== 'awaiting_response') return;
  const row = order.fulfillment;
  const recipient = emailVariablesSchema.parse(row.emailVariables).email.trim().toLowerCase();
  // Lock the purchaser's record even when it currently has no bounce, so a recorded
  // bounce and any reservation without approval are ordered in the same database.
  const [purchaser] = await tx
    .select({ email: authors.email, status: authors.emailStatus })
    .from(authors)
    .where(eq(authors.authorId, row.authorId))
    .for('share');
  if (
    purchaser?.email.trim().toLowerCase() !== recipient ||
    (purchaser.status !== 'hard_bounce' && purchaser.status !== 'soft_bounce')
  ) {
    return;
  }
  return editableUpdate(
    order,
    {
      status: 'held',
      holdReason: proofEmailBounceHold,
      nextAutomaticReleaseAt: null,
      lastError: null,
    },
    tx,
  );
}

export async function submitPrintOrder(
  order: Order,
  input: {
    confirmationId: string;
    confirmedTotalEur: number;
    proofVersion?: number;
    checkedInbox?: boolean;
  },
  actor: string,
  automatic = false,
) {
  const row = order.fulfillment;
  if (row.status === 'submitted' || row.status === 'submitting' || row.status === 'uncertain')
    return order;
  const proof = reviewedProof(row);
  const quote = quoteSchema.nullable().parse(row.quote);
  const edition = readSquareEdition(order.request.printingOptions);
  const proofOnly = isStaffProof(order);
  const adminOrder = isAdminOrder(order);
  const directOrderId = readDirectPrintOrderId(order.request.printingOptions);
  if (
    order.request.status !== 'requested' ||
    row.provider !== 'lulu' ||
    row.status !== 'proof_ready' ||
    row.holdReason ||
    row.leaseId ||
    row.vendor ||
    (!automatic &&
      !adminOrder &&
      (row.creditsSpent > 0 || directOrderId) &&
      input.checkedInbox !== true) ||
    (!row.proofSentAt && !adminOrder) ||
    (proofOnly && row.copies !== 1) ||
    !proof?.qaPassed ||
    proof.qaCriticalCount > 0 ||
    !quote ||
    ((quote.options || input.proofVersion !== undefined) &&
      row.proofVersion !== input.proofVersion) ||
    (edition &&
      (row.binding !== 'hardcover' ||
        (!automatic && input.checkedInbox !== true) ||
        row.proofVersion !== input.proofVersion ||
        !isReadyLuluProof(proof, edition, quote))) ||
    quote.confirmationId !== input.confirmationId ||
    quote.totalEur !== input.confirmedTotalEur
  ) {
    throw new PrintError(
      'print_not_approved',
      adminOrder
        ? 'Review the current proof and confirm the landed price first.'
        : 'Confirm the current emailed proof and landed price first.',
    );
  }
  if (automatic) {
    const policy = receiptPolicySchema.safeParse(order.request.printingOptions).data?.receiptPolicy;
    if (
      adminOrder ||
      order.request.status !== 'requested' ||
      policy?.provider !== 'lulu' ||
      !policy.automaticFulfillment ||
      !(await hasPurchaserPrintPayment(row.authorId, order.request.id))
    ) {
      throw new PrintError('automatic_print_unavailable', 'This order requires staff release.');
    }
    if (!luluConfigured()) {
      throw new PrintError('lulu_not_configured', 'Lulu is temporarily unavailable.', 503);
    }
  }
  if (
    !automatic &&
    !adminOrder &&
    !(await hasPurchaserPrintPayment(row.authorId, order.request.id))
  ) {
    throw new PrintError('print_not_paid', 'A confirmed payment is required to send this order.');
  }
  const reviewStatus = requirePaidProofReview(
    order,
    proof,
    automatic ? 'automatic_lulu' : 'standard',
  );
  requireCurrentLuluProduct(order, quote, edition);
  if (!edition && !isReadyLuluProof(proof, null, quote)) {
    throw new PrintError(
      'print_not_approved',
      'Prepare a proof with confirmed Lulu file validation before submitting this order.',
    );
  }
  const shippingAddress = validateLuluShipping(shippingSchema.parse(row.shippingSnapshot));
  if (edition) {
    await authorizeSquareLuluPreparation(order, edition, (await getPrintSettings()).maxEurPerCopy);
  } else if (automatic) {
    await requireAvailablePrintCountry(shippingAddress.country_code);
  }
  const context = renderInput(order);
  await Promise.all([
    ensureProofFileAvailable(proof.interior, context, 'interior'),
    ensureProofFileAvailable(proof.cover, context, 'cover'),
  ]);
  const current = await currentLuluQuote(order, proof, quote, shippingAddress, automatic);
  if (current.order) return current.order;
  const currentQuote = current.quote;
  const isDefaultTrackedService = requiresGround(order)
    ? quote.shippingLevel === fasterLuluShippingLevel &&
      currentQuote.shippingLevel === fasterLuluShippingLevel
    : quote.options && quote.shippingLevel === quote.cheapestShippingLevel;
  if ((!automatic || !isDefaultTrackedService) && !sameReviewedShipping(quote, currentQuote)) {
    return editableUpdate(order, {
      quote: currentQuote,
      ...(automatic && { nextAutomaticReleaseAt: null }),
      lastError:
        quote.options && currentQuote.shippingLevel !== quote.shippingLevel
          ? 'The selected Lulu service is unavailable. Review the current options and confirm a service.'
          : 'Review the latest Lulu price and delivery estimate before confirming.',
    });
  }
  const [interiorUrl, coverUrl] = await proofLinks(order, proof, duration.supplier);
  const externalId = row.luluExternalId ?? printOrderNumber(order.request.id);
  order = await db.transaction(async (tx) => {
    await assertDispatchPayment(tx, order);
    const [setting] = await tx
      .select({
        max: printFulfillmentSettings.maxEurPerCopy,
        provider: printFulfillmentSettings.defaultProvider,
        automatic: printFulfillmentSettings.automaticLuluRelease,
      })
      .from(printFulfillmentSettings)
      .where(eq(printFulfillmentSettings.id, 'global'))
      .for('share');
    if (automatic && (setting?.provider !== 'lulu' || !setting.automatic)) return order;
    const deliveryHold = await holdForProofEmailBounce(order, reviewStatus, tx);
    if (deliveryHold) return deliveryHold;
    const ceiling = Number(setting?.max ?? 0);
    if (
      ceiling <= 0 ||
      Math.round(currentQuote.totalEur * 100) > Math.round(ceiling * 100) * row.copies
    ) {
      if (automatic) {
        return editableUpdate(
          order,
          {
            quote: currentQuote,
            nextAutomaticReleaseAt: null,
            lastError: 'The current landed EUR cost exceeds the per-copy ceiling.',
          },
          tx,
        );
      }
      throw new PrintError(
        'lulu_ceiling_exceeded',
        'The landed EUR cost exceeds the per-copy ceiling.',
      );
    }
    if (await printOrderNumberInUse(tx, externalId, order.request.id)) {
      throw new PrintError(
        'print_order_number_conflict',
        'Another print request already uses this order number. Use manual fulfillment for this order.',
        409,
      );
    }
    return editableUpdate(
      order,
      {
        status: 'submitting',
        luluExternalId: externalId,
        approvedAt: new Date(),
        approvedBy: actor,
        nextAutomaticReleaseAt: null,
        quote: automatic ? currentQuote : quote,
        lastError: null,
      },
      tx,
    );
  });
  if (order.fulfillment.status !== 'submitting') return order;
  let receipt: PrintVendor;
  try {
    if (typeof luluClient.ensureConfiguredLuluWebhook === 'function') {
      await luluClient.ensureConfiguredLuluWebhook().catch(() => null);
    }
    receipt = vendorSchema.parse(
      await submitLuluJob({
        externalId,
        podPackageId: quote.podPackageId,
        copies: row.copies,
        shippingAddress,
        interiorUrl,
        coverUrl,
        shippingLevel: currentQuote.shippingLevel,
        title: emailVariablesSchema.parse(row.emailVariables).storyTitle,
      }),
    );
    if (!vendorMatchesOrder(order, receipt)) throw new Error('LULU_CREATE_MISMATCH');
  } catch (error) {
    if (automatic && error instanceof LuluAuthenticationError) {
      return editableUpdate(order, {
        status: 'proof_ready',
        approvedAt: null,
        approvedBy: null,
        nextAutomaticReleaseAt: new Date(Date.now() + duration.automaticRetry),
        lastError: 'Automatic Lulu release will retry after an authentication error.',
        quote,
      });
    }
    if (error instanceof LuluHttpError && error.status === 400) {
      return editableUpdate(order, {
        status: 'manual_review',
        quote: null,
        lastError: error.detail
          ? `Lulu rejected the print order: ${error.detail}`
          : 'Lulu rejected the print order before creating a job.',
      });
    }
    return editableUpdate(order, {
      status: 'uncertain',
      lastError:
        'Lulu submission may have succeeded. Reconcile this order before any further action.',
    });
  }
  return recordVendor(order, receipt);
}

export async function cancelSubmittedLuluOrder(order: Order, reason: string, _actor: string) {
  const row = order.fulfillment;
  if (row.provider !== 'lulu' || row.status !== 'submitted') {
    throw new PrintError(
      'lulu_cancel_unavailable',
      'Only submitted Lulu print jobs can be canceled.',
      409,
    );
  }
  const vendor = priorVendor(order);
  if (!vendor) {
    throw new PrintError(
      'lulu_cancel_unavailable',
      'No Lulu vendor job is linked to this print request yet.',
      409,
    );
  }
  if (!LULU_CANCELABLE_STATUSES.has(vendor.status.toUpperCase())) {
    throw new PrintError(
      'lulu_cancel_unavailable',
      `Lulu job in status ${vendor.status} can no longer be canceled.`,
      409,
    );
  }
  if (typeof luluClient.cancelLuluJob !== 'function') {
    throw new PrintError('lulu_not_configured', 'Lulu cancellation client is unavailable.', 503);
  }
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new PrintError('lulu_cancel_reason_required', 'Provide a reason for cancellation.', 400);
  }
  const after = await luluClient.cancelLuluJob(vendor.id);
  const refreshed = await getLuluJob(vendor.id).catch(() => ({
    ...vendor,
    status: after.name,
  }));
  return recordVendor(order, vendorSchema.parse(refreshed));
}

function statusForVendor(status: string) {
  switch (status.toUpperCase()) {
    case 'IN_PRODUCTION':
      return 'in_printing' as const;
    case 'SHIPPED':
      return 'shipped' as const;
    case 'DELIVERED':
      return 'delivered' as const;
    case 'CANCELED':
    case 'CANCELLED':
      return 'cancelled' as const;
    case 'ERROR':
    case 'REJECTED':
      return 'error' as const;
    default:
      return null;
  }
}

function luluExternalId(order: Order) {
  // Jobs sent before the packing slip change used the full request UUID.
  return order.fulfillment.luluExternalId ?? order.request.id;
}

function vendorMatchesOrder(order: Order, vendor: PrintVendor) {
  const externalId = luluExternalId(order);
  return (
    vendor.externalId === externalId &&
    vendor.lines?.length === 1 &&
    vendor.lines[0].external_id === externalId + '-1'
  );
}

function priorVendor(order: Order) {
  return vendorSchema.nullable().parse(order.fulfillment.vendor);
}

async function recordVendor(order: Order, value: PrintVendor) {
  if (!vendorMatchesOrder(order, value)) return order;
  const environment = process.env.LULU_PRINT_ENVIRONMENT;
  if (environment !== 'production' && environment !== 'sandbox') return order;
  const previous = priorVendor(order);
  if (
    previous &&
    (previous.id !== value.id || (previous.environment && previous.environment !== environment))
  )
    return order;
  const { costs, ...job } = value;
  const actualCosts =
    costs?.amountExclTax !== undefined ? costs : await getLuluJobCosts(job.id).catch(() => costs);
  const vendor = vendorSchema.parse({
    ...job,
    environment,
    createdAt: previous?.createdAt ?? job.createdAt,
    costs: actualCosts ?? previous?.costs,
  });
  const status = statusForVendor(vendor.status);
  const newlyDispatched =
    order.fulfillment.status !== 'submitted' &&
    environment === 'production' &&
    status !== 'cancelled' &&
    status !== 'error' &&
    vendor.status.toUpperCase() !== 'PAYMENT_FAILED';
  const recorded = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(printFulfillments)
      .set({ status: 'submitted', vendor, lastError: null, updatedAt: nextRevisionTime(order) })
      .where(
        and(
          eq(printFulfillments.printRequestId, order.request.id),
          eq(printFulfillments.updatedAt, order.fulfillment.updatedAt),
          inArray(printFulfillments.status, ['submitting', 'uncertain', 'submitted']),
        ),
      )
      .returning();
    if (!row)
      throw new PrintError(
        'stale_print_attempt',
        'The Lulu order status was updated concurrently.',
      );
    if (status)
      await tx
        .update(printRequests)
        .set({ status, updatedAt: new Date() })
        .where(eq(printRequests.id, order.request.id));
    return { ...order, fulfillment: row };
  });
  if (newlyDispatched) await notifyAdminPrintDispatched(recorded);
  if (environment === 'production' && vendor.createdAt) {
    try {
      const actual = actualCosts;
      if (actual?.amountExclTax !== undefined) {
        const cost = await recordLuluNativeCost(
          order.request.id,
          job.id,
          recorded.fulfillment.updatedAt,
          {
            currency: actual.currency,
            amountExclTax: actual.amountExclTax,
          },
        );
        if (cost) await convertLuluCostToEur(cost);
      }
    } catch {
      console.warn('[PrintOrder] Lulu cost capture deferred', { printRequestId: order.request.id });
    }
  }
  return recorded;
}

export async function reconcilePrintOrder(order: Order) {
  const row = order.fulfillment;
  if (
    row.status === 'manual_dispatching' &&
    row.approvedAt &&
    Date.now() - row.approvedAt.getTime() >= duration.lease
  ) {
    return editableUpdate(order, {
      status: 'manual_uncertain',
      lastError: 'Manual dispatch may have succeeded. Check the provider email.',
    });
  }
  if (!['submitting', 'uncertain', 'submitted'].includes(row.status)) return order;
  const edition = readSquareEdition(order.request.printingOptions);
  if (edition) requireSquareSupplier(edition);
  const vendor = priorVendor(order);
  const result = vendor ? await getLuluJob(vendor.id) : await findLuluJob(luluExternalId(order));
  if (result) return recordVendor(order, vendorSchema.parse(result));
  if (row.status === 'submitting' && row.updatedAt.getTime() < Date.now() - 2 * 60_000) {
    return editableUpdate(order, {
      status: 'uncertain',
      lastError: 'No Lulu job has been found. Keep the order on hold while you reconcile it.',
    });
  }
  return order;
}

export async function pendingPrintOrders(limit = 3) {
  return db
    .select({ id: printFulfillments.printRequestId })
    .from(printFulfillments)
    .where(availableForPreparation(new Date()))
    .orderBy(printFulfillments.updatedAt)
    .limit(limit);
}

function availableForAutomaticRelease(now: Date) {
  return and(
    eq(printFulfillments.provider, 'lulu'),
    eq(printFulfillments.status, 'proof_ready'),
    eq(printRequests.status, 'requested'),
    isNotNull(printFulfillments.ticketId),
    isNull(printFulfillments.holdReason),
    isNull(printFulfillments.leaseId),
    isNull(printFulfillments.vendor),
    lte(printFulfillments.nextAutomaticReleaseAt, now),
  );
}

export async function releaseApprovedLuluOrder(printRequestId: string) {
  if (!(await getPrintSettings()).automaticLuluRelease) return;
  const [order] = await views()
    .where(
      and(
        eq(printFulfillments.printRequestId, printRequestId),
        availableForAutomaticRelease(new Date()),
      ),
    )
    .limit(1);
  if (order && getPrintProofReview(order.fulfillment).status === 'approved') {
    await releaseAutomaticLuluOrder(order);
  }
}

export async function releaseDueLuluOrders(limit = 3) {
  if (!(await getPrintSettings()).automaticLuluRelease) return [];
  const candidates = await views()
    .where(availableForAutomaticRelease(new Date()))
    .orderBy(printFulfillments.nextAutomaticReleaseAt)
    .limit(limit);
  return Promise.allSettled(candidates.map(releaseAutomaticLuluOrder));
}

async function releaseAutomaticLuluOrder(order: Order) {
  try {
    const quote = quoteSchema.safeParse(order.fulfillment.quote).data;
    if (!quote) throw new PrintError('print_not_approved', 'Review the Lulu quote before release.');
    const result = await submitPrintOrder(
      order,
      {
        confirmationId: quote.confirmationId,
        confirmedTotalEur: quote.totalEur,
        proofVersion: order.fulfillment.proofVersion,
      },
      automaticReleaseActor,
      true,
    );
    if (result.fulfillment.status === 'submitted') {
      const vendor = vendorSchema.safeParse(result.fulfillment.vendor).data;
      if (vendor && ['PAYMENT_FAILED', 'ERROR', 'REJECTED'].includes(vendor.status.toUpperCase())) {
        console.warn('[PrintOrder] Automatic Lulu release requires payment or supplier follow-up', {
          printRequestId: order.request.id,
          supplierStatus: vendor.status,
        });
      }
    }
    return result;
  } catch (error) {
    if (error instanceof PrintError && error.code === 'stale_print_attempt') return;
    const needsStaff =
      error instanceof PrintError && error.status < 500 && error.code !== 'proof_review_pending';
    try {
      await editableUpdate(order, {
        nextAutomaticReleaseAt: needsStaff ? null : new Date(Date.now() + duration.automaticRetry),
        lastError: needsStaff ? error.message : 'Automatic Lulu release will retry.',
      });
    } catch (updateError) {
      if (!(updateError instanceof PrintError) || updateError.code !== 'stale_print_attempt')
        throw updateError;
    }
  }
}

export async function pollLuluOrders() {
  const now = Date.now();
  const candidates = await views()
    .where(
      and(
        eq(printFulfillments.provider, 'lulu'),
        inArray(printFulfillments.status, ['submitting', 'uncertain', 'submitted']),
        lt(printFulfillments.updatedAt, new Date(now - 2 * 60_000)),
        or(
          inArray(printFulfillments.status, ['submitting', 'uncertain']),
          inArray(printRequests.status, ['requested', 'in_printing', 'packing']),
          and(
            eq(printRequests.status, 'shipped'),
            lt(printFulfillments.updatedAt, new Date(now - 60 * 60_000)),
          ),
        ),
      ),
    )
    .orderBy(printFulfillments.updatedAt)
    .limit(10);
  return Promise.allSettled(
    candidates.map(async (order) => {
      const row = order.fulfillment;
      try {
        const updated = await reconcilePrintOrder(order);
        if (updated.fulfillment.updatedAt.getTime() === row.updatedAt.getTime()) {
          await editableUpdate(order, {});
        }
      } catch {
        try {
          await editableUpdate(order, {});
        } catch {
          /* a newer update won */
        }
        console.warn('[PrintOrder] Lulu status poll deferred', {
          printRequestId: order.request.id,
        });
      }
    }),
  );
}

export async function pollLuluCosts() {
  if (process.env.LULU_PRINT_ENVIRONMENT !== 'production') return [];
  const now = new Date();
  const candidates = await db
    .select({ fulfillment: printFulfillments, request: printRequests, cost: printFulfillmentCosts })
    .from(printFulfillments)
    .innerJoin(printRequests, eq(printRequests.id, printFulfillments.printRequestId))
    .leftJoin(printFulfillmentCosts, eq(printFulfillmentCosts.printRequestId, printRequests.id))
    .where(
      and(
        eq(printFulfillments.provider, 'lulu'),
        eq(printFulfillments.status, 'submitted'),
        sql`${printFulfillments.vendor}->>'id' ~ '^[0-9]+$'`,
        sql`${printFulfillments.vendor}->>'environment' IS DISTINCT FROM 'sandbox'`,
        isNull(printFulfillmentCosts.amountEur),
        or(
          isNull(printFulfillments.nextLuluCostCheckAt),
          lte(printFulfillments.nextLuluCostCheckAt, now),
        ),
      ),
    )
    .orderBy(
      sql`coalesce(${printFulfillments.nextLuluCostCheckAt}, ${printFulfillments.updatedAt})`,
      printRequests.id,
    )
    .limit(10);

  return Promise.allSettled(
    candidates.map(async ({ cost, ...order }) => {
      const due = order.fulfillment.nextLuluCostCheckAt;
      const [claimed] = await db
        .update(printFulfillments)
        .set({ nextLuluCostCheckAt: new Date(now.getTime() + 60 * 60_000) })
        .where(
          and(
            eq(printFulfillments.printRequestId, order.request.id),
            due
              ? eq(printFulfillments.nextLuluCostCheckAt, due)
              : isNull(printFulfillments.nextLuluCostCheckAt),
          ),
        )
        .returning({ id: printFulfillments.printRequestId });
      if (!claimed) return;
      try {
        if (cost) await convertLuluCostToEur(cost);
        else await reconcilePrintOrder(order);
      } catch {
        console.warn('[PrintOrder] Lulu cost reconciliation deferred', {
          printRequestId: order.request.id,
        });
      }
    }),
  );
}

export async function reconcileLuluWebhook(id: string, externalId: string) {
  const [order] = await views().where(
    luluOrderNumberPattern.test(externalId)
      ? eq(printFulfillments.luluExternalId, externalId)
      : eq(printFulfillments.printRequestId, externalId),
  );
  if (
    !order ||
    luluExternalId(order) !== externalId ||
    !['submitting', 'uncertain', 'submitted'].includes(order.fulfillment.status)
  ) {
    return;
  }

  const edition = readSquareEdition(order.request.printingOptions);
  if (edition) requireSquareSupplier(edition);
  const existing = priorVendor(order);
  if (existing && existing.id !== id) return;
  const result = existing ? await getLuluJob(id) : await findLuluJob(externalId);
  if (result?.id === id) await recordVendor(order, vendorSchema.parse(result));
}

export async function reserveManualPrint(
  order: Order,
  input: {
    partnerId: string;
    proofVersion: number;
    checkedInbox: boolean;
    automatic?: boolean;
    recipient: string;
    previewId: string;
    urgentReason?: string;
  },
  actor: string,
) {
  const edition = readSquareEdition(order.request.printingOptions);
  const row = order.fulfillment;
  const proofOnly = isStaffProof(order);
  const adminOrder = isAdminOrder(order);
  const proof = reviewedProof(row);
  const urgent = input.urgentReason !== undefined;
  const urgentReason = urgentPrinterReason.optional().safeParse(input.urgentReason);
  if (!urgentReason.success || (urgent && (input.automatic || adminOrder))) {
    throw new PrintError(
      'urgent_print_unavailable',
      'Urgent dispatch requires a paid customer order, a manual send, and a reason of 10–500 characters.',
    );
  }
  if (
    order.request.status !== 'requested' ||
    row.provider !== 'manual' ||
    requiresGround(order) ||
    row.vendor ||
    row.luluExternalId ||
    row.leaseId ||
    readPrintCancellation(order.request.printingOptions).cancellationRequestedAt ||
    (input.automatic ? adminOrder : !input.checkedInbox) ||
    row.proofVersion !== input.proofVersion ||
    row.status !== 'proof_ready' ||
    row.holdReason ||
    (!row.proofSentAt && !adminOrder) ||
    (proofOnly && row.copies !== 1) ||
    !proof?.qaPassed ||
    proof.qaCriticalCount > 0
  ) {
    throw new PrintError(
      'manual_print_not_ready',
      adminOrder
        ? 'The current admin proof must pass QA before dispatch.'
        : 'The current emailed proof must pass QA before dispatch.',
    );
  }
  if (!adminOrder && !(await hasPurchaserPrintPayment(row.authorId, order.request.id))) {
    throw new PrintError('print_not_paid', 'A confirmed payment is required to send this order.');
  }
  const reviewStatus = requirePaidProofReview(order, proof, urgent ? 'urgent_local' : 'standard');
  const [provider] = await db
    .select({ id: printProviders.id })
    .from(printProviders)
    .where(eq(printProviders.id, order.request.printProviderId));
  if (!provider)
    throw new PrintError('print_partner_unavailable', 'The manual print provider is unavailable.');
  const context = renderInput(order);
  requireSquareProofPageCount(order, edition, proof.pageCount);
  await Promise.all([
    ensureProofFileAvailable(proof.interior, context, 'interior'),
    ensureProofFileAvailable(proof.cover, context, 'cover'),
  ]);
  assetFile(proof.interior, context, 'interior');
  assetFile(proof.cover, context, 'cover');
  const reservationId = randomUUID();
  const squareOrder = edition
    ? {
        copies: row.copies,
        proofOnly,
        shipping: shippingSchema.parse(row.shippingSnapshot),
      }
    : undefined;
  // Use scoped links for a large printer delivery before reserving the dispatch.
  const downloads = printerProofUsesLinks(proof)
    ? await proofLinks(order, proof, duration.customer)
    : null;
  const reserved = await db.transaction(async (tx) => {
    await assertDispatchPayment(tx, order);
    await lockAssignedPrinter(tx, order, input.partnerId, input.recipient, !!input.automatic);
    const deliveryHold = await holdForProofEmailBounce(order, reviewStatus, tx);
    if (deliveryHold) return deliveryHold;
    const reservedAt = new Date();
    return editableUpdate(
      order,
      {
        status: 'manual_dispatching',
        vendor: {
          reservationId,
          partnerId: input.partnerId,
          recipient: input.recipient,
          previewId: input.previewId,
          reservedAt: reservedAt.toISOString(),
          automatic: !!input.automatic,
          ...(urgent && { urgentReason: urgentReason.data, actor, proofVersion: row.proofVersion }),
        },
        approvedBy: actor,
        approvedAt: reservedAt,
      },
      tx,
    );
  });
  if (reserved.fulfillment.status === 'held') {
    throw new PrintError('print_proof_email_bounced', proofEmailBounceHold);
  }
  return {
    reservationId,
    ...(squareOrder ? { squareOrder } : {}),
    ...(downloads ? { downloadLinks: { interior: downloads[0], cover: downloads[1] } } : {}),
    interiorUri: `gs://${proof.interior.bucket}/${proof.interior.object}`,
    coverUri: `gs://${proof.cover.bucket}/${proof.cover.object}`,
    proofFiles: {
      interior: { generation: proof.interior.generation, sha256: proof.interior.sha256 },
      cover: { generation: proof.cover.generation, sha256: proof.cover.sha256 },
    },
  };
}

export async function finalizeManualPrint(
  order: Order,
  reservationId: string,
  outcome: 'sent' | 'uncertain',
) {
  const row = order.fulfillment;
  const reservation = row.vendor as { reservationId?: string; partnerId?: string } | null;
  if (
    !['manual_dispatching', 'manual_sent', 'manual_uncertain'].includes(row.status) ||
    reservation?.reservationId !== reservationId
  ) {
    throw new PrintError(
      'manual_reservation_mismatch',
      'The manual dispatch reference did not match.',
    );
  }
  if (row.status === 'manual_sent' || (row.status === 'manual_uncertain' && outcome !== 'sent'))
    return order;
  const finalized = await editableUpdate(order, {
    status: outcome === 'sent' ? 'manual_sent' : 'manual_uncertain',
    vendor: { ...reservation, id: reservationId, status: outcome, tracking: [] },
    lastError:
      outcome === 'uncertain'
        ? 'Manual dispatch may have succeeded. Check the provider email before taking further action.'
        : null,
  });
  if (finalized.fulfillment.status === 'manual_sent') await notifyAdminPrintDispatched(finalized);
  return finalized;
}

export async function correctPrintShipping(
  order: Order,
  correction: PrintShippingAddress,
  actor: string,
  expectedProofVersion?: number,
) {
  requireEditable(order);
  const row = order.fulfillment;
  if (expectedProofVersion !== undefined && expectedProofVersion !== row.proofVersion) {
    throw new PrintError(
      'stale_print_correction',
      'Reload the ticket and confirm the current address.',
    );
  }
  if (row.status !== 'held' || !row.holdReason) {
    throw new PrintError(
      'print_order_hold_required',
      'Place the order on hold before correcting its shipping address.',
    );
  }
  const previous = shippingSchema.parse(row.shippingSnapshot);
  const recipientTaxId =
    correction.recipient_tax_id ??
    (correction.country_code === previous.country_code &&
    correction.name.trim() === previous.name.trim()
      ? previous.recipient_tax_id
      : undefined);
  const shipping = shippingSchema.parse({ ...correction, recipient_tax_id: recipientTaxId });
  await requireAvailablePrintCountry(shipping.country_code);
  if (row.provider === 'lulu') validateLuluShipping(shipping);
  const changes = proofRevisionChanges(order);
  return editableUpdate(order, {
    ...changes,
    shippingSnapshot: {
      addressId: (row.shippingSnapshot as { addressId?: string }).addressId,
      buyerRecipient: (row.shippingSnapshot as { buyerRecipient?: unknown }).buyerRecipient,
      ...shipping,
      correctedBy: actor,
      correctedAt: new Date().toISOString(),
    },
    emailVariables: {
      ...emailVariablesSchema.parse(changes.emailVariables),
      line1: shipping.street1,
      line2: shipping.street2 ?? '',
      city: shipping.city,
      stateRegion: shipping.state_code ?? '',
      postalCode: shipping.postcode,
      country: shipping.country_code,
      phone: shipping.phone_number,
    },
  });
}

async function requireAvailablePrintCountry(country: string) {
  const providers = await db
    .select({ countries: printProviders.availableCountries })
    .from(printProviders)
    .where(eq(printProviders.isActive, true));
  if (!providers.some(({ countries }) => Array.isArray(countries) && countries.includes(country))) {
    throw new PrintError('country_unsupported', 'Printing is unavailable for this country.', 404);
  }
}
