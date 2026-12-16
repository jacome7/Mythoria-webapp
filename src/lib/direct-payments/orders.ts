import type { PrintSnapshot } from '@/lib/print/checkout';
import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, lte, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '@/db';
import {
  authors,
  directEditJobs,
  directEntitlementLedger,
  directOrderRefunds,
  directOrders,
  directPrintCheckouts,
  paymentEvents,
  paymentOrders,
  productGenerationRequests,
  stories,
  storyGenerationRequests,
} from '@/db/schema';
import { prepareDirectStoryRetry, terminalDirectStoryFailures } from '@/lib/direct-story-retry';
import { captureOrderReferral } from '@/db/services/referrals';
import { referralFlags } from '@/lib/referrals/policy';
import {
  hasPremiumBookMarker,
  isPremiumBookAudience,
  readPremiumBookMarker,
} from '@/lib/premium-children-book/contract';
import {
  isBookFormatEditable,
  premiumGenerationEnabled,
} from '@/lib/premium-children-book/selection';
import {
  DIRECT_EDIT_PACK_UNITS,
  DIRECT_PRICES,
  isDirectPackProduct,
  openDirectRefundStatuses,
  priceDirectPrint,
  splitDirectPrice,
  type DirectProduct,
} from './catalog';
import {
  applyEntitlementEntry,
  applyWalletEntry,
  getDirectBalance,
  lockActiveDirectAuthor,
  lockDirectAuthor,
  type DirectTransaction,
} from './entitlements';
import { DirectPaymentError, requireDirectPayments } from './flags';
import {
  canonicalOptions,
  sameOptions,
  type DirectCheckoutRequest,
  type DirectQuoteRequest,
} from './order-input';
import { directStripeTaxCode } from './stripe-tax';

export type DirectOrder = typeof directOrders.$inferSelect;
const localHoldMs = 30 * 60 * 1000;
const stripeHoldMs = 60 * 60 * 1000;

type Reader = typeof db | DirectTransaction;

function packQuantity(product: DirectProduct, options: DirectOrder['options']) {
  if (!isDirectPackProduct(product) || !options || !('packs' in options)) return {};
  return { packCount: options.packs, unitsAdded: options.packs * DIRECT_EDIT_PACK_UNITS[product] };
}

export function publicDirectOrder(order: DirectOrder) {
  return {
    id: order.id,
    orderId: order.id,
    requestKey: order.requestKey,
    status: order.status,
    product: order.product,
    targetId: order.targetId,
    actionId: order.actionId,
    options: order.options,
    priceCents: order.priceCents,
    walletCents: order.walletCents,
    stripeCents: order.stripeCents,
    isFree: order.isFree,
    currency: 'EUR' as const,
    expiresAt: order.expiresAt,
    canRestoreBalance: Boolean(order.restoredAt && order.status === 'ready'),
    balanceConvertedCents: order.balanceConvertedCents,
    restoredAt: order.restoredAt,
    refundedCents: order.refundedCents,
    ...packQuantity(order.product, order.options),
  };
}

async function storyPrice(
  reader: Reader,
  authorId: string,
  input: DirectQuoteRequest,
  options: DirectOrder['options'],
) {
  // A purchaser can be different from the author. Keep the story until checkout commits.
  const [story] = await reader
    .select()
    .from(stories)
    .where(eq(stories.storyId, input.targetId!))
    .for('key share');
  const owner = story?.authorId === authorId;
  const premium = hasPremiumBookMarker(story?.features);
  const publicProduct = input.product === 'print' || (input.product === 'self_print' && !premium);
  if (!story || (!owner && !(publicProduct && story.isPublic && story.status === 'published'))) {
    throw new DirectPaymentError('direct_story_not_found', 404);
  }
  if (input.product === 'ebook' || input.product === 'premium_ebook') {
    if (!isBookFormatEditable(story.status)) throw new DirectPaymentError('story_not_editable');
    if (premium !== (input.product === 'premium_ebook'))
      throw new DirectPaymentError('book_type_changed');
    if (premium) {
      const [author] = await reader
        .select({ enabled: authors.experimentalFeaturesEnabled })
        .from(authors)
        .where(eq(authors.authorId, authorId));
      if (
        !premiumGenerationEnabled() ||
        !author?.enabled ||
        !isPremiumBookAudience(story.targetAudience) ||
        readPremiumBookMarker(story.features)?.state !== 'draft'
      )
        throw new DirectPaymentError('book_type_not_available');
    }
    return DIRECT_PRICES[input.product];
  }
  if (story.status !== 'published') throw new DirectPaymentError('story_not_published');
  if (input.product === 'print' && options && 'format' in options) {
    if ((options.format === 'square') !== premium)
      throw new DirectPaymentError('print_edition_changed');
    return priceDirectPrint(options, story.chapterCount);
  }
  if (input.product === 'audiobook' || input.product === 'self_print') {
    const [active] = await reader
      .select({ runId: productGenerationRequests.runId })
      .from(productGenerationRequests)
      .where(
        and(
          eq(productGenerationRequests.storyId, story.storyId),
          eq(
            productGenerationRequests.actionType,
            input.product === 'audiobook' ? 'audiobook_generation' : 'self_print',
          ),
          inArray(productGenerationRequests.status, ['pending', 'queued', 'running']),
        ),
      )
      .limit(1);
    if (active) throw new DirectPaymentError('direct_product_in_progress');
    return DIRECT_PRICES[input.product];
  }
  throw new DirectPaymentError('invalid_direct_product', 400);
}

async function buildQuote(
  reader: Reader,
  authorId: string,
  input: DirectQuoteRequest,
  options: DirectOrder['options'],
) {
  const balance = await getDirectBalance(authorId, reader);
  const units = packQuantity(input.product, options);
  const isFree = input.product === 'ebook' && balance.freeEbooks > 0;
  let priceCents: number;
  if (isDirectPackProduct(input.product)) {
    priceCents = DIRECT_PRICES[input.product] * (units.packCount ?? 1);
  } else {
    const listPrice = await storyPrice(reader, authorId, input, options);
    priceCents = isFree ? 0 : listPrice;
  }
  return {
    product: input.product,
    targetId: input.targetId ?? null,
    options,
    priceCents,
    isFree,
    ...splitDirectPrice(priceCents, balance.balanceCents, input.useWallet),
    balanceCents: balance.balanceCents,
    currency: 'EUR' as const,
    ...units,
  };
}

export async function quoteDirectOrder(authorId: string, input: DirectQuoteRequest) {
  const options = canonicalOptions(input);
  await reconcileRecentTarget(authorId, input);
  return db.transaction(async (tx) => {
    await lockActiveDirectAuthor(tx, authorId);
    await expireLocalOrders(tx, authorId);
    const existing = await findActiveOrder(tx, authorId, input, options);
    if (existing) {
      return {
        ...publicDirectOrder(existing),
        balanceCents: (await getDirectBalance(authorId, tx)).balanceCents,
      };
    }
    requireDirectPayments();
    return buildQuote(tx, authorId, input, options);
  });
}

async function findActiveOrder(
  tx: DirectTransaction,
  authorId: string,
  input: DirectQuoteRequest,
  options: DirectOrder['options'],
) {
  if (!input.targetId) return undefined;
  const candidates = await tx
    .select()
    .from(directOrders)
    .where(
      and(
        eq(directOrders.authorId, authorId),
        eq(directOrders.product, input.product),
        eq(directOrders.targetId, input.targetId),
        inArray(directOrders.status, ['pending_payment', 'ready']),
      ),
    );
  return candidates.find((candidate) => sameOptions(candidate.options, options));
}

export async function creditDirectPack(tx: DirectTransaction, order: DirectOrder) {
  const { unitsAdded } = packQuantity(order.product, order.options);
  if (!unitsAdded) throw new DirectPaymentError('invalid_direct_edit_pack');
  await applyEntitlementEntry(tx, {
    authorId: order.authorId,
    actionId: order.id,
    kind: 'pack',
    product: order.product,
    ...(order.product === 'image_edits'
      ? { purchasedImageEdits: unitsAdded }
      : { purchasedTextEdits: unitsAdded }),
  });
}

function directPackSpends(order: DirectOrder) {
  const paidUnits =
    order.product === 'image_edits'
      ? directEntitlementLedger.purchasedImageEdits
      : directEntitlementLedger.purchasedTextEdits;
  return and(
    eq(directEntitlementLedger.authorId, order.authorId),
    eq(directEntitlementLedger.kind, 'spend'),
    sql`${paidUnits} < 0`,
    sql`${directEntitlementLedger.createdAt} >= ${order.capturedAt?.toISOString() ?? order.createdAt.toISOString()}::timestamptz`,
  );
}

/** Call with the author's wallet lock held. */
export async function hasPendingDirectPackSpend(tx: DirectTransaction, order: DirectOrder) {
  const [pending] = await tx
    .select({ entryId: directEntitlementLedger.entryId })
    .from(directEntitlementLedger)
    .innerJoin(
      directEditJobs,
      and(
        eq(directEditJobs.authorId, directEntitlementLedger.authorId),
        eq(directEntitlementLedger.product, directEditJobs.product),
        sql`split_part(${directEntitlementLedger.actionId}, ':', 1) = ${directEditJobs.jobId}::text`,
      ),
    )
    .where(and(directPackSpends(order), eq(directEditJobs.status, 'pending')))
    .limit(1);
  return Boolean(pending);
}

/** Call with the author's wallet lock held. */
export async function revokeDirectPack(tx: DirectTransaction, order: DirectOrder) {
  const { unitsAdded } = packQuantity(order.product, order.options);
  if (!unitsAdded) return false;
  const balance = await getDirectBalance(order.authorId, tx);
  const image = order.product === 'image_edits';
  const revoke = Math.min(
    unitsAdded,
    image ? balance.purchasedImageEdits : balance.purchasedTextEdits,
  );
  const release = alias(directEntitlementLedger, 'release');
  // Only an exact reversal of this action can cancel a spend for refund eligibility.
  const reversed = tx
    .select({ entryId: release.entryId })
    .from(release)
    .where(
      and(
        eq(release.authorId, directEntitlementLedger.authorId),
        eq(release.actionId, directEntitlementLedger.actionId),
        eq(release.kind, 'release'),
        sql`${release.product} is not distinct from ${directEntitlementLedger.product}`,
        sql`${release.freeEbooks} = -${directEntitlementLedger.freeEbooks}`,
        sql`${release.freeImageEdits} = -${directEntitlementLedger.freeImageEdits}`,
        sql`${release.freeTextEdits} = -${directEntitlementLedger.freeTextEdits}`,
        sql`${release.purchasedImageEdits} = -${directEntitlementLedger.purchasedImageEdits}`,
        sql`${release.purchasedTextEdits} = -${directEntitlementLedger.purchasedTextEdits}`,
      ),
    );
  const [spentAfterCapture] = await tx
    .select({ entryId: directEntitlementLedger.entryId })
    .from(directEntitlementLedger)
    .where(and(directPackSpends(order), notExists(reversed)))
    .limit(1);
  await applyEntitlementEntry(tx, {
    authorId: order.authorId,
    actionId: order.id,
    kind: 'revoke',
    product: order.product,
    ...(image ? { purchasedImageEdits: -revoke } : { purchasedTextEdits: -revoke }),
  });
  return revoke === unitsAdded && !spentAfterCapture;
}

export async function reserveDirectOrder(
  authorId: string,
  input: DirectCheckoutRequest,
  checkout: {
    returnUrl: string;
    email: string;
    locale?: string;
    printSnapshot?: PrintSnapshot;
    metadata?: Record<string, unknown>;
    emailCampaignRecipientId?: string;
  },
) {
  const options = canonicalOptions(input);
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify([
        input.product,
        input.targetId ?? null,
        options,
        input.useWallet,
        checkout.returnUrl,
      ]),
    )
    .digest('hex');
  await reconcileRecentTarget(authorId, input);
  return db.transaction(async (tx) => {
    await lockActiveDirectAuthor(tx, authorId);
    await expireLocalOrders(tx, authorId);
    const [existing] = await tx
      .select()
      .from(directOrders)
      .where(
        and(eq(directOrders.authorId, authorId), eq(directOrders.requestKey, input.requestKey)),
      );
    async function checkPrintSnapshot(order: DirectOrder) {
      if (!checkout.printSnapshot || !order.stripeCents) return;
      const [saved] = await tx
        .select({
          matches: sql<boolean>`${directPrintCheckouts.snapshot} = ${JSON.stringify(checkout.printSnapshot)}::jsonb`,
        })
        .from(directPrintCheckouts)
        .where(eq(directPrintCheckouts.orderId, order.id));
      // Checkouts opened before migration 0068 still use the original browser flow.
      if (saved && !saved.matches) throw new DirectPaymentError('print_selection_changed');
    }
    if (existing) {
      if (existing.requestHash !== requestHash)
        throw new DirectPaymentError('direct_checkout_conflict');
      await checkPrintSnapshot(existing);
      return existing;
    }
    const active = await findActiveOrder(tx, authorId, input, options);
    if (!active) requireDirectPayments();
    const quote = active ?? (await buildQuote(tx, authorId, input, options));
    if (
      input.expected &&
      (input.expected.priceCents !== quote.priceCents ||
        input.expected.walletCents !== quote.walletCents ||
        input.expected.stripeCents !== quote.stripeCents)
    )
      throw new DirectPaymentError('quote_changed');
    if (active) {
      await checkPrintSnapshot(active);
      return active;
    }

    const id = randomUUID();
    const external = quote.stripeCents > 0;
    const pack = isDirectPackProduct(quote.product);
    const now = new Date();
    const expiresAt =
      !external && pack ? null : new Date(now.getTime() + (external ? stripeHoldMs : localHoldMs));
    if (external) {
      const taxCode = directStripeTaxCode(quote.product);
      const [paymentOrder] = await tx
        .insert(paymentOrders)
        .values({
          orderId: id,
          checkoutAttemptId: input.requestKey,
          checkoutRequestHash: requestHash,
          authorId,
          amount: quote.stripeCents,
          currency: 'EUR',
          provider: 'stripe',
          emailCampaignRecipientId: checkout.emailCampaignRecipientId,
          creditBundle: {
            credits: 0,
            directProduct: quote.product,
            directWalletCents: quote.walletCents,
            ...packQuantity(quote.product, options),
            price: quote.stripeCents / 100,
          },
          metadata: {
            ...checkout.metadata,
            direct: {
              product: quote.product,
              targetId: quote.targetId,
              email: checkout.email,
              locale: checkout.locale,
              taxCode,
              ...(quote.product === 'print' && options && 'delivery' in options
                ? { delivery: options.delivery }
                : {}),
            },
          },
          expiresAt,
        })
        .returning();
      await tx.insert(paymentEvents).values({
        orderId: id,
        eventType: 'order_created',
        data: { provider: 'stripe', directProduct: quote.product },
      });
      if (referralFlags().program) await captureOrderReferral(tx, paymentOrder);
    }
    const [order] = await tx
      .insert(directOrders)
      .values({
        id,
        authorId,
        requestKey: input.requestKey,
        requestHash,
        product: quote.product,
        targetId: quote.targetId,
        options,
        status: external ? 'pending_payment' : pack ? 'consumed' : 'ready',
        priceCents: quote.priceCents,
        walletCents: quote.walletCents,
        stripeCents: quote.stripeCents,
        isFree: quote.isFree,
        expiresAt,
        paymentOrderId: external ? id : null,
        capturedAt: external ? null : now,
        consumedAt: !external && pack ? now : null,
        returnUrl: checkout.returnUrl,
      })
      .returning();
    if (external && order.product === 'print' && checkout.printSnapshot) {
      await tx
        .insert(directPrintCheckouts)
        .values({ orderId: id, snapshot: checkout.printSnapshot });
    }
    if (input.bookDetails && (order.product === 'ebook' || order.product === 'premium_ebook')) {
      const { customAuthor, dedicationMessage } = input.bookDetails;
      if (order.targetId && (customAuthor !== undefined || dedicationMessage !== undefined)) {
        await tx
          .update(stories)
          .set({ customAuthor, dedicationMessage })
          .where(and(eq(stories.storyId, order.targetId), eq(stories.authorId, authorId)));
      }
    }
    await applyWalletEntry(tx, {
      authorId,
      orderId: id,
      amountCents: -quote.walletCents,
      kind: 'reserve',
      idempotencyKey: `reserve:${id}`,
    });
    if (order.isFree)
      await applyEntitlementEntry(tx, {
        authorId,
        actionId: id,
        kind: 'spend',
        product: 'ebook',
        freeEbooks: -1,
      });
    if (pack && !external) await creditDirectPack(tx, order);
    return order;
  });
}

/** Release unused wallet and welcome allowances once an order is conclusively closed. */
export async function releaseDirectOrder(tx: DirectTransaction, order: DirectOrder) {
  await applyWalletEntry(tx, {
    authorId: order.authorId,
    orderId: order.id,
    amountCents: order.walletCents,
    kind: 'release',
    idempotencyKey: `release:${order.id}`,
  });
  if (order.isFree)
    await applyEntitlementEntry(tx, {
      authorId: order.authorId,
      actionId: order.id,
      kind: 'release',
      product: 'ebook',
      freeEbooks: 1,
    });
}

async function expireLocalOrders(tx: DirectTransaction, authorId: string) {
  const now = new Date();
  const expired = await tx
    .update(directOrders)
    .set({ status: 'expired', updatedAt: now })
    .where(
      and(
        eq(directOrders.authorId, authorId),
        eq(directOrders.status, 'ready'),
        eq(directOrders.stripeCents, 0),
        lte(directOrders.expiresAt, now),
      ),
    )
    .returning();
  for (const order of expired) await releaseDirectOrder(tx, order);
}

export async function lockDirectOrder(tx: DirectTransaction, authorId: string, orderId: string) {
  await lockDirectAuthor(tx, authorId);
  const [order] = await tx
    .select()
    .from(directOrders)
    .where(and(eq(directOrders.authorId, authorId), eq(directOrders.id, orderId)))
    .for('update');
  return order;
}

export async function hasOpenDirectRefund(tx: DirectTransaction, orderId: string) {
  const [open] = await tx
    .select({ id: directOrderRefunds.id })
    .from(directOrderRefunds)
    .where(
      and(
        eq(directOrderRefunds.orderId, orderId),
        inArray(directOrderRefunds.status, [...openDirectRefundStatuses]),
      ),
    )
    .limit(1);
  return Boolean(open);
}

export async function consumeDirectOrder(
  input: {
    authorId: string;
    orderId: string;
    product: DirectProduct;
    targetId: string;
    actionId: string;
    options?: unknown;
  },
  tx?: DirectTransaction,
) {
  const consume = async (transaction: DirectTransaction) => {
    const order = await lockDirectOrder(transaction, input.authorId, input.orderId);
    if (!order) throw new DirectPaymentError('direct_order_not_found', 404);
    const options = canonicalOptions(input);
    if (
      order.product !== input.product ||
      order.targetId !== input.targetId ||
      !sameOptions(order.options, options)
    ) {
      throw new DirectPaymentError('direct_order_mismatch');
    }
    if (order.status === 'consumed' && order.actionId === input.actionId) {
      if (
        (order.product === 'audiobook' || order.product === 'self_print') &&
        (await hasOpenDirectRefund(transaction, order.id))
      ) {
        throw new DirectPaymentError('direct_order_not_ready', 402);
      }
      return order;
    }
    if (order.status !== 'ready' || (order.expiresAt && order.expiresAt.getTime() <= Date.now())) {
      throw new DirectPaymentError('direct_order_not_ready', 402);
    }
    // A settled Stripe order must remain fulfillable even if new direct checkouts are paused.
    if (!order.capturedAt || (await hasOpenDirectRefund(transaction, order.id))) {
      throw new DirectPaymentError('direct_order_not_ready', 402);
    }
    if (order.product === 'print' && options && 'format' in options) {
      if (order.refundedCents || order.balanceConvertedCents)
        throw new DirectPaymentError('payment_review_required');
      const [story] = await transaction
        .select({ chapterCount: stories.chapterCount })
        .from(stories)
        .where(eq(stories.storyId, input.targetId));
      if (!story || priceDirectPrint(options, story.chapterCount) !== order.priceCents) {
        throw new DirectPaymentError('print_edition_changed');
      }
    }
    const [updated] = await transaction
      .update(directOrders)
      .set({
        status: 'consumed',
        consumedAt: new Date(),
        actionId: input.actionId,
        restoredAt: null,
        updatedAt: new Date(),
      })
      .where(eq(directOrders.id, order.id))
      .returning();
    return updated;
  };
  return tx ? consume(tx) : db.transaction(consume);
}

export async function restoreDirectOrder(
  input: { authorId: string; orderId: string; actionId: string },
  tx?: DirectTransaction,
) {
  const restore = async (transaction: DirectTransaction) => {
    const order = await lockDirectOrder(transaction, input.authorId, input.orderId);
    if (!order || order.actionId !== input.actionId || order.status !== 'consumed') return false;
    await transaction
      .update(directOrders)
      .set({
        status: 'ready',
        consumedAt: null,
        actionId: null,
        restoredAt: new Date(),
        // Wallet-funded runs remain retryable after a failure, even if a run exceeded the initial hold.
        expiresAt: order.stripeCents ? null : new Date(Date.now() + localHoldMs),
        updatedAt: new Date(),
      })
      .where(eq(directOrders.id, order.id));
    return true;
  };
  return tx ? restore(tx) : db.transaction(restore);
}

export async function restoreDirectOrderByAction(
  input: { authorId: string; actionId: string; product: DirectProduct },
  tx?: DirectTransaction,
) {
  const transaction = tx ?? db;
  const [order] = await transaction
    .select({ id: directOrders.id })
    .from(directOrders)
    .where(
      and(
        eq(directOrders.authorId, input.authorId),
        eq(directOrders.actionId, input.actionId),
        eq(directOrders.product, input.product),
      ),
    );
  return order ? restoreDirectOrder({ ...input, orderId: order.id }, tx) : false;
}

export async function getOwnedDirectOrder(authorId: string, orderId: string) {
  const [order] = await db
    .select()
    .from(directOrders)
    .where(and(eq(directOrders.authorId, authorId), eq(directOrders.id, orderId)));
  if (!order) throw new DirectPaymentError('direct_order_not_found', 404);
  return order;
}

export async function directOrderNeedsDispatch(order: DirectOrder) {
  const { actionId, authorId, targetId, product, status } = order;
  if (
    status !== 'consumed' ||
    !actionId ||
    !targetId ||
    (product !== 'audiobook' && product !== 'self_print')
  ) {
    return false;
  }
  const [pending] = await db
    .select({ runId: productGenerationRequests.runId })
    .from(productGenerationRequests)
    .where(
      and(
        eq(productGenerationRequests.runId, actionId),
        eq(productGenerationRequests.authorId, authorId),
        eq(productGenerationRequests.storyId, targetId),
        eq(
          productGenerationRequests.actionType,
          product === 'audiobook' ? 'audiobook_generation' : 'self_print',
        ),
        eq(productGenerationRequests.fundingSource, 'direct_payment'),
        eq(productGenerationRequests.status, 'pending'),
      ),
    );
  return Boolean(pending);
}

export async function reconcileLocalDirectOrder(order: DirectOrder) {
  if (
    order.status === 'ready' &&
    !order.stripeCents &&
    order.expiresAt &&
    order.expiresAt <= new Date()
  ) {
    await db.transaction(async (tx) => {
      await lockDirectAuthor(tx, order.authorId);
      await expireLocalOrders(tx, order.authorId);
    });
  } else if (order.status === 'consumed' && order.actionId) {
    const restored = await db.transaction(async (tx) => {
      const { actionId, authorId, targetId, product } = order;
      if (!actionId || !targetId) return false;
      if (product === 'ebook' || product === 'premium_ebook') {
        if (!(await prepareDirectStoryRetry(tx, { authorId, storyId: targetId, runId: actionId })))
          return false;
      } else if (product === 'audiobook' || product === 'self_print') {
        const [run] = await tx
          .select({ status: productGenerationRequests.status })
          .from(productGenerationRequests)
          .where(
            and(
              eq(productGenerationRequests.runId, actionId),
              eq(productGenerationRequests.authorId, authorId),
            ),
          )
          .for('share');
        if (run?.status !== 'failed') return false;
      } else {
        return false;
      }
      return restoreDirectOrder({ authorId, orderId: order.id, actionId }, tx);
    });
    if (!restored) return order;
  } else {
    return order;
  }
  return getOwnedDirectOrder(order.authorId, order.id);
}

async function reconcileRecentTarget(authorId: string, input: DirectQuoteRequest) {
  if (!input.targetId) return;
  const [order] = await db
    .select()
    .from(directOrders)
    .where(
      and(
        eq(directOrders.authorId, authorId),
        eq(directOrders.product, input.product),
        eq(directOrders.targetId, input.targetId),
        eq(directOrders.status, 'consumed'),
      ),
    )
    .orderBy(desc(directOrders.updatedAt))
    .limit(1);
  if (order) await reconcileLocalDirectOrder(order);
}

export async function restoreDirectOrderToBalance(
  authorId: string,
  orderId: string,
  request: { consent: true; restoredAt: string; expectedCents: number },
) {
  return db.transaction(async (tx) => {
    const order = await lockDirectOrder(tx, authorId, orderId);
    if (!order) throw new DirectPaymentError('direct_order_not_found', 404);
    const amountCents = order.stripeCents - order.refundedCents;
    if (
      !request.consent ||
      !order.restoredAt ||
      order.restoredAt.toISOString() !== request.restoredAt ||
      amountCents !== request.expectedCents
    )
      throw new DirectPaymentError('direct_balance_restore_changed');
    if (order.status === 'refunded' && order.restoredAt) return order;
    if (
      order.status !== 'ready' ||
      !order.restoredAt ||
      (await hasOpenDirectRefund(tx, order.id))
    ) {
      throw new DirectPaymentError('direct_order_cannot_restore_balance');
    }
    await releaseDirectOrder(tx, order);
    await applyWalletEntry(tx, {
      authorId,
      orderId,
      amountCents,
      kind: 'refund_to_balance',
      idempotencyKey: `refund-to-balance:${order.id}`,
    });
    const [updated] = await tx
      .update(directOrders)
      .set({
        status: 'refunded',
        balanceConvertedCents: amountCents,
        updatedAt: new Date(),
      })
      .where(eq(directOrders.id, order.id))
      .returning();
    return updated;
  });
}

export function awaitingDirectRestoration() {
  return and(
    eq(directOrders.status, 'consumed'),
    or(
      and(
        inArray(directOrders.product, ['ebook', 'premium_ebook']),
        sql`exists (
          select 1 from ${storyGenerationRequests} as r
          where r.run_id = ${directOrders.actionId} and r.terminal_at is not null
          and r.status in (${sql.join(
            terminalDirectStoryFailures.map((status) => sql`${status}`),
            sql`, `,
          )})
        )`,
      ),
      and(
        inArray(directOrders.product, ['audiobook', 'self_print']),
        sql`exists (
          select 1 from ${productGenerationRequests} as r
          where r.run_id = ${directOrders.actionId} and r.status = 'failed'
        )`,
      ),
    ),
  );
}
export async function directReconciliationCandidates(limit = 100) {
  const now = new Date();
  return db
    .select()
    .from(directOrders)
    .where(
      or(
        and(
          inArray(directOrders.status, ['ready', 'pending_payment']),
          lte(directOrders.expiresAt, now),
        ),
        awaitingDirectRestoration(),
      ),
    )
    .orderBy(directOrders.updatedAt)
    .limit(limit);
}
