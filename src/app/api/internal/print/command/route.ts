import {
  assignPrinter,
  eligiblePartnerCount,
  previewPrinter,
  sendPrinter,
  verifyPrinter,
} from '@/lib/print/partner-dispatch';
import { printerDraft } from '@/lib/print/printer-message';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { stories, directOrders } from '@/db/schema';
import { toPremiumBookReaderData } from '@/lib/premium-children-book/reader';
import {
  downloadPremiumReadingImage,
  loadPublishedPremiumBook,
} from '@/lib/premium-children-book/storage';
import { getPrintSettings, setPrintSettings } from '@/lib/print/checkout';
import { cancelPrintBeforeDispatch } from '@/lib/print/cancellation';
import {
  readDirectPrintOrderId,
  bindingSchema,
  forceLayoutConfirmationSchema,
  PrintError,
  providerSchema,
  shippingSchema,
  urgentPrinterReason,
} from '@/lib/print/contracts';
import {
  cancelSubmittedLuluOrder,
  forceAcceptLayout,
  recheckLayout,
  reviewLayout,
  correctPrintShipping,
  correctSquareEdition,
  hasPaidOrderForStory,
  preparePrintOrderNow,
  printOrderView,
  queuePrintPreparation,
  recordPrintProofReply,
  reconcilePrintOrder,
  refreshPrintShipping,
  resolvePrintProofIssue,
  revisePrintProof,
  selectPrintShipping,
  setPrintHold,
  submitPrintOrder,
  withPrintTicket,
} from '@/lib/print/fulfillment';
import { verifyPrintIdentity } from '@/lib/print/oidc';
import { getSupportPrintOrder, supportPrintOrderLookupSchema } from '@/lib/print/purchaser-orders';
import {
  createAdminPrintOrder,
  createStaffPrintProof,
  findAdminPrintOrderMatches,
  recoverAdminPrintOrder,
  recoverLegacyPrintOrderLink,
} from '@/lib/print/staff-proof';

export const dynamic = 'force-dynamic';

const ticket = z.object({ printRequestId: z.string().uuid(), ticketId: z.string().uuid() });
const layoutProof = z.object({
  proofVersion: z.number().int().positive(),
  proofIdentity: z.string().regex(/^[a-f0-9]{64}$/),
});
const shippingQuoteVersion = z.object({
  confirmationId: z.uuid(),
  proofVersion: z.number().int().positive(),
});
const commandSchema = z.object({
  actor: z.object({ email: z.string().email().max(255) }),
  operation: z.enum([
    'getConfig',
    'getSupportPrintOrder',
    'setConfig',
    'hasPaidOrderForStory',
    'getPremiumEdition',
    'getPremiumEditionImage',
    'createStaffProof',
    'createAdminOrder',
    'createAdminOrderV2',
    'recoverAdminOrder',
    'findAdminOrderMatches',
    'get',
    'select',
    'prepare',
    'hold',
    'recordProofReply',
    'resolveProofIssue',
    'clear',
    'revise',
    'selectShipping',
    'refreshShipping',
    'submit',
    'reconcile',
    'cancel',
    'cancelBeforeDispatch',
    'acceptLayout',
    'forceAcceptLayout',
    'fixLayout',
    'recheckLayout',
    'assignPrinter',
    'previewPrinter',
    'sendPrinter',
    'verifyPrinter',
    'retryPrinter',
    'correctShipping',
    'correctSquareEdition',
  ]),
  input: z.unknown(),
});
const noStore = { 'cache-control': 'private, no-store' };

async function readPremiumEdition(storyId: string) {
  const [story] = await db
    .select({ authorId: stories.authorId, features: stories.features })
    .from(stories)
    .where(and(eq(stories.storyId, storyId), eq(stories.status, 'published')));
  const edition =
    story && (await loadPublishedPremiumBook(storyId, story.authorId, story.features));
  if (!edition)
    throw new PrintError('edition_unavailable', 'Published premium edition not found.', 404);
  return edition;
}

async function runCommand({ actor, operation, input }: z.infer<typeof commandSchema>) {
  if (operation === 'getConfig')
    return {
      ...(await getPrintSettings()),
      eligiblePartnerCount: await eligiblePartnerCount().catch(() => null),
    };
  if (operation === 'getSupportPrintOrder') {
    return getSupportPrintOrder(supportPrintOrderLookupSchema.parse(input));
  }
  if (operation === 'getPremiumEdition') {
    const { storyId } = z.object({ storyId: z.uuid().toLowerCase() }).parse(input);
    const book = await readPremiumEdition(storyId);
    return { ...toPremiumBookReaderData(book), revision: book.revision };
  }
  if (operation === 'getPremiumEditionImage') {
    const { storyId, revision, image } = z
      .object({
        storyId: z.uuid().toLowerCase(),
        revision: z.uuid().toLowerCase(),
        image: z.string().regex(/^(front|back|motif|[1-9]\d?)$/),
      })
      .parse(input);
    const book = await readPremiumEdition(storyId);
    if (book.revision !== revision)
      throw new PrintError('edition_changed', 'The published edition changed.', 404);
    const asset =
      image === 'front' || image === 'back'
        ? book.covers[image]
        : image === 'motif'
          ? book.motifArtwork
          : book.pages[Number(image) - 1]?.reading;
    if (!asset) throw new PrintError('edition_image_missing', 'Image not found.', 404);
    const { bytes, contentType } = await downloadPremiumReadingImage(storyId, asset);
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...noStore,
        'content-type': contentType,
        'x-content-type-options': 'nosniff',
      },
    });
  }
  if (operation === 'createStaffProof') {
    const values = z
      .object({
        storyId: z.uuid().toLowerCase(),
        revision: z.uuid().toLowerCase(),
        intentId: z.uuid().toLowerCase().optional(),
        shippingAddress: shippingSchema.extend({ phone_number: z.string().trim().min(1).max(30) }),
      })
      .parse(input);
    return createStaffPrintProof(values, actor.email);
  }
  if (operation === 'createAdminOrder' || operation === 'createAdminOrderV2') {
    const intentId = z.uuid().toLowerCase();
    const values = z
      .object({
        storyId: z.uuid().toLowerCase(),
        bookFormat: z.enum(['premium_square', 'standard_a5']),
        binding: bindingSchema,
        copies: z.number().int().min(1).max(10),
        orderKind: z.enum(['staff_proof', 'admin_order']),
        provider: providerSchema,
        shippingAddress: shippingSchema.extend({ phone_number: z.string().trim().min(1).max(30) }),
        legacyTicketId: z.uuid().toLowerCase().optional(),
        intentId: operation === 'createAdminOrderV2' ? intentId : intentId.optional(),
        revision: z.uuid().toLowerCase().optional(),
        allowRepeat: z.boolean().optional(),
        confirmSeparateLegacyShipment: z.boolean().optional(),
      })
      .parse(input);
    const result = await createAdminPrintOrder(values, actor.email);
    if (operation === 'createAdminOrder' && 'status' in result) {
      throw new PrintError(
        'print_order_match',
        'An existing print order may cover this request. Review the existing ticket before creating another.',
      );
    }
    return result;
  }
  if (operation === 'recoverAdminOrder') {
    const { storyId, intentId } = z
      .object({ storyId: z.uuid().toLowerCase(), intentId: z.uuid().toLowerCase() })
      .parse(input);
    return recoverAdminPrintOrder(storyId, intentId, actor.email);
  }
  if (operation === 'findAdminOrderMatches') {
    const { storyId, requestedThrough, revision } = z
      .object({
        storyId: z.uuid().toLowerCase(),
        requestedThrough: z.iso.datetime({ offset: true }).optional(),
        revision: z.uuid().toLowerCase().optional(),
      })
      .parse(input);
    return findAdminPrintOrderMatches(
      storyId,
      requestedThrough ? new Date(requestedThrough) : undefined,
      revision,
    );
  }
  if (operation === 'hasPaidOrderForStory') {
    const { storyId, requestedThrough } = z
      .object({
        storyId: z.string().uuid(),
        requestedThrough: z.iso.datetime({ offset: true }).optional(),
      })
      .parse(input);
    return hasPaidOrderForStory(storyId, requestedThrough ? new Date(requestedThrough) : undefined);
  }
  if (operation === 'setConfig') {
    const values = z
      .object({
        defaultProvider: z.enum(['none', 'lulu']),
        automaticLuluRelease: z.boolean().optional(),
        automaticPartnerRelease: z.boolean().optional(),
        inboxVerified: z.boolean().optional(),
        proofReviewHours: z.number().int().min(1).max(168).optional(),
        maxEurPerCopy: z.number().min(0).max(99999999.99),
        hardcoverEnabled: z.boolean().optional(),
        groundEnabled: z.boolean().optional(),
        hardcoverCredits: z.never().optional(),
      })
      .parse(input);
    // A failed ticket check must never prevent an emergency pause.
    const eligibleCount = values.automaticPartnerRelease
      ? await eligiblePartnerCount()
      : await eligiblePartnerCount().catch(() => null);
    const settings = await setPrintSettings(
      { ...values, maxEurPerCopy: Number(values.maxEurPerCopy.toFixed(2)) },
      actor.email,
    );
    return { ...settings, eligiblePartnerCount: eligibleCount };
  }
  const { printRequestId, ticketId } = ticket.parse(input);
  const order = await withPrintTicket(printRequestId, ticketId).catch(async (error: unknown) => {
    if (
      operation !== 'get' ||
      !(error instanceof PrintError) ||
      error.code !== 'print_ticket_mismatch'
    ) {
      throw error;
    }
    // The Admin ticket already references this legacy upgrade, but the WebApp may have lost the reply.
    if (!(await recoverLegacyPrintOrderLink(printRequestId, ticketId, actor.email))) throw error;
    return withPrintTicket(printRequestId, ticketId);
  });

  switch (operation) {
    case 'get': {
      const result = await printOrderView(order);
      const id = readDirectPrintOrderId(order.request.printingOptions);
      if (!id) return result;
      const [payment] = await db
        .select({
          orderId: directOrders.id,
          priceCents: directOrders.priceCents,
          walletCents: directOrders.walletCents,
          stripeCents: directOrders.stripeCents,
        })
        .from(directOrders)
        .where(
          and(
            eq(directOrders.id, id),
            eq(directOrders.authorId, order.fulfillment.authorId),
            eq(directOrders.product, 'print'),
            eq(directOrders.targetId, order.request.storyId),
            eq(directOrders.actionId, order.request.id),
          ),
        );
      return { ...result, payment };
    }
    case 'prepare': {
      const { runImmediately } = z.object({ runImmediately: z.boolean().optional() }).parse(input);
      return printOrderView(
        runImmediately ? await preparePrintOrderNow(order) : await queuePrintPreparation(order),
      );
    }
    case 'select': {
      const { provider } = z.object({ provider: providerSchema }).parse(input);
      return printOrderView(await revisePrintProof(order, provider));
    }
    case 'revise':
      if (
        z.object({ proofVersion: z.number().int().positive() }).parse(input).proofVersion !==
        order.fulfillment.proofVersion
      )
        throw new PrintError(
          'stale_print_attempt',
          'Refresh the order before revising this proof.',
        );
      return printOrderView(await revisePrintProof(order));
    case 'correctSquareEdition': {
      const correction = z
        .object({
          expectedRevision: z.uuid(),
          correctedRevision: z.uuid(),
          reason: z.string().trim().min(1).max(500),
        })
        .parse(input);
      return printOrderView(await correctSquareEdition(order, correction, actor.email));
    }
    case 'hold': {
      const { reason } = z.object({ reason: z.string().trim().min(1).max(800) }).parse(input);
      return printOrderView(await setPrintHold(order, reason));
    }
    case 'recordProofReply': {
      const reply = z
        .object({
          proofVersion: z.number().int().positive(),
          senderEmail: z.email().max(255),
          messageId: z.string().trim().min(1).max(255),
          receivedAt: z.iso.datetime({ offset: true }),
          disposition: z.enum(['approval', 'objection', 'cancellation', 'address_correction']),
        })
        .parse(input);
      return recordPrintProofReply(order, reply);
    }
    case 'resolveProofIssue': {
      const { issueId } = z.object({ issueId: z.string().regex(/^[a-f0-9]{64}$/) }).parse(input);
      return printOrderView(await resolvePrintProofIssue(order, issueId));
    }
    case 'clear':
      return printOrderView(await setPrintHold(order, null));
    case 'selectShipping': {
      const selection = shippingQuoteVersion
        .extend({ shippingLevel: z.string().trim().min(1).max(80) })
        .parse(input);
      return printOrderView(await selectPrintShipping(order, selection));
    }
    case 'refreshShipping':
      return printOrderView(await refreshPrintShipping(order, shippingQuoteVersion.parse(input)));
    case 'submit': {
      const approval = z
        .object({
          confirmationId: z.string().uuid(),
          checkedInbox: z.literal(true),
          confirmedTotalEur: z.number().positive(),
          proofVersion: z.number().int().positive().optional(),
        })
        .parse(input);
      return printOrderView(await submitPrintOrder(order, approval, actor.email));
    }
    case 'reconcile':
      return printOrderView(await reconcilePrintOrder(order));
    case 'cancel': {
      const { reason } = z.object({ reason: z.string().trim().min(1).max(800) }).parse(input);
      return printOrderView(await cancelSubmittedLuluOrder(order, reason, actor.email));
    }
    case 'cancelBeforeDispatch': {
      const { reason } = z.object({ reason: z.string().trim().min(1).max(500) }).parse(input);
      return printOrderView(await cancelPrintBeforeDispatch(order, reason, actor.email));
    }
    case 'correctShipping': {
      const { shippingAddress, expectedProofVersion } = z
        .object({
          customerConfirmed: z.literal(true),
          shippingAddress: shippingSchema,
          expectedProofVersion: z.number().int().positive().optional(),
        })
        .parse(input);
      return printOrderView(
        await correctPrintShipping(order, shippingAddress, actor.email, expectedProofVersion),
      );
    }
    case 'recheckLayout':
      return printOrderView(await recheckLayout(order, layoutProof.parse(input), actor.email));
    case 'forceAcceptLayout':
      return printOrderView(
        await forceAcceptLayout(
          order,
          layoutProof.parse(input),
          actor.email,
          forceLayoutConfirmationSchema.parse(input),
        ),
      );
    case 'fixLayout':
    case 'acceptLayout':
      return printOrderView(
        await reviewLayout(order, layoutProof.parse(input), actor.email, operation === 'fixLayout'),
      );
    case 'assignPrinter': {
      const data = z
        .object({ proofVersion: z.number().int().positive(), partnerId: z.uuid() })
        .parse(input);
      return printOrderView(await assignPrinter(order, data.partnerId, data.proofVersion));
    }
    case 'previewPrinter':
      return previewPrinter(order, printerDraft.parse(input));
    case 'sendPrinter': {
      const { previewId, checkedInbox, urgentReason, ...draft } = printerDraft
        .extend({
          previewId: z.string().regex(/^[a-f0-9]{64}$/),
          checkedInbox: z.literal(true),
          urgentReason: urgentPrinterReason.optional(),
        })
        .parse(input);
      return printOrderView(
        await sendPrinter(order, draft, {
          previewId,
          checkedInbox,
          actor: actor.email,
          urgentReason,
        }),
      );
    }
    case 'verifyPrinter':
      return printOrderView(
        await verifyPrinter(
          order,
          actor.email,
          z.object({ reservationId: z.uuid() }).parse(input).reservationId,
        ),
      );
    case 'retryPrinter':
      return printOrderView(
        await verifyPrinter(
          order,
          actor.email,
          z.object({ reservationId: z.uuid() }).parse(input).reservationId,
          z
            .object({ reason: z.string().trim().min(1).max(500), verifiedNotSent: z.literal(true) })
            .parse(input),
        ),
      );
  }
}

export async function POST(request: Request) {
  try {
    await verifyPrintIdentity(request, 'admin');
    const command = commandSchema.parse(await request.json());
    const data = await runCommand(command);
    if (data instanceof Response) return data;
    return Response.json({ data }, { headers: noStore });
  } catch (error) {
    if (error instanceof PrintError) {
      return Response.json(
        { error: { code: error.code, message: error.message } },
        { status: error.status, headers: noStore },
      );
    }
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return Response.json(
        { error: { code: 'invalid_print_command', message: 'Invalid print command.' } },
        { status: 400, headers: noStore },
      );
    }
    console.error('[PrintOrder] Internal print command failed');
    return Response.json(
      { error: { code: 'print_command_failed', message: 'Print command failed.' } },
      { status: 502, headers: noStore },
    );
  }
}
