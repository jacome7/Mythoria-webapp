import Stripe from 'stripe';
import { and, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  directOrderRefunds,
  directOrders,
  paymentEvents,
  paymentOrders,
  printFulfillments,
  type DirectRefundStatus,
} from '@/db/schema';
import { recordSettledFiscalRefund } from '@/db/services/fiscal-refunds';
import {
  getStripeClient,
  mapToStripeCheckoutLocale,
  paymentService,
  recordStripeCheckoutAttached,
} from '@/db/services/payment';
import { recordDirectPurchase } from '@/lib/direct-purchase';
import { isDirectPackProduct, openDirectRefundStatuses, type DirectProduct } from './catalog';
import { DirectPaymentError } from './flags';
import { directPaymentLogger } from './http';
import type { DirectTransaction } from './entitlements';
import {
  creditDirectPack,
  getOwnedDirectOrder,
  hasPendingDirectPackSpend,
  lockDirectOrder,
  reconcileLocalDirectOrder,
  releaseDirectOrder,
  revokeDirectPack,
  type DirectOrder,
} from './orders';
import { directStripeTaxCode, snapshotDirectStripeTax } from './stripe-tax';

const productNames: Record<DirectProduct, [string, string, string, string, string]> = {
  ebook: [
    'Personalized eBook',
    'Livro digital personalizado',
    'Libro digital personalizado',
    'Livre numérique personnalisé',
    'Personalisiertes E-Book',
  ],
  premium_ebook: [
    'Premium children’s eBook',
    'Livro digital infantil premium',
    'Libro digital infantil prémium',
    'Livre numérique jeunesse premium',
    'Premium-Kinder-E-Book',
  ],
  audiobook: ['Audiobook', 'Audiolivro', 'Audiolibro', 'Livre audio', 'Hörbuch'],
  self_print: [
    'Self-print PDF',
    'PDF para impressão própria',
    'PDF para imprimir',
    'PDF à imprimer',
    'PDF zum Selbstdrucken',
  ],
  image_edits: [
    'Image edits',
    'Edições de imagens',
    'Ediciones de imágenes',
    'Retouches d’images',
    'Bildbearbeitungen',
  ],
  text_edits: [
    'Text edits',
    'Edições de texto',
    'Ediciones de texto',
    'Retouches de texte',
    'Textbearbeitungen',
  ],
  print: ['Printed book', 'Livro impresso', 'Libro impreso', 'Livre imprimé', 'Gedrucktes Buch'],
};
const localePrefixes = ['en', 'pt', 'es', 'fr', 'de'];

function stripeId(value: { id: string } | string | null | undefined) {
  return typeof value === 'string' ? value : (value?.id ?? null);
}

function getReturnUrls(order: DirectOrder) {
  if (!order.returnUrl) throw new Error('Direct Checkout return URL is missing');
  const success = new URL(order.returnUrl);
  success.searchParams.set('directOrderId', order.id);
  success.searchParams.delete('directPayment');
  const cancel = new URL(success);
  cancel.searchParams.set('directPayment', 'cancel');
  return { success_url: success.href, cancel_url: cancel.href };
}

async function externalOrder(id: string) {
  const [paymentOrder] = await db.select().from(paymentOrders).where(eq(paymentOrders.orderId, id));
  return paymentOrder;
}

async function createSession(
  order: DirectOrder,
  paymentOrder: NonNullable<Awaited<ReturnType<typeof externalOrder>>>,
) {
  const metadata = paymentOrder.metadata as {
    direct?: { email: string; locale?: string; taxCode?: string };
  } | null;
  const checkout = metadata?.direct;
  if (!checkout || !order.expiresAt) throw new Error('Direct Checkout details are missing');
  const locale = mapToStripeCheckoutLocale(checkout.locale);
  const title =
    productNames[order.product][Math.max(0, localePrefixes.indexOf(locale.slice(0, 2)))];
  const stripeMetadata = {
    mythoriaDirectOrderId: order.id,
    mythoriaOrderId: paymentOrder.orderId,
    mythoriaAuthorId: order.authorId,
  };
  const session = await getStripeClient().checkout.sessions.create(
    {
      mode: 'payment',
      locale,
      client_reference_id: order.id,
      customer_email: checkout.email,
      customer_creation: 'always',
      billing_address_collection: 'required',
      tax_id_collection: { enabled: true },
      automatic_tax: { enabled: true },
      expires_at: Math.floor(order.expiresAt.getTime() / 1000),
      line_items: [
        {
          price_data: {
            currency: 'eur',
            unit_amount: order.stripeCents,
            tax_behavior: 'inclusive',
            product_data: {
              name: title,
              tax_code: checkout.taxCode ?? directStripeTaxCode(order.product),
            },
          },
          quantity: 1,
        },
      ],
      metadata: stripeMetadata,
      payment_intent_data: { metadata: stripeMetadata },
      ...getReturnUrls(order),
    },
    { idempotencyKey: `direct-order:${order.id}` },
  );
  await db.transaction(async (tx) => {
    const attachedAt = new Date();
    const [attached] = await tx
      .update(paymentOrders)
      .set({ providerOrderId: session.id, updatedAt: attachedAt })
      .where(
        and(eq(paymentOrders.orderId, paymentOrder.orderId), isNull(paymentOrders.providerOrderId)),
      )
      .returning();
    if (!attached) return;
    await recordStripeCheckoutAttached(tx, attached, session, attachedAt);
  });
  return session;
}

async function expireReservedOrder(order: DirectOrder, session?: Stripe.Checkout.Session) {
  return db.transaction(async (tx) => {
    const current = await lockDirectOrder(tx, order.authorId, order.id);
    if (
      !current ||
      (current.status !== 'pending_payment' && current.status !== 'ready') ||
      (current.stripeCents && current.capturedAt)
    )
      return current ?? order;
    if (current.paymentOrderId) {
      const [legacy] = await tx
        .select()
        .from(paymentOrders)
        .where(eq(paymentOrders.orderId, current.paymentOrderId))
        .for('update');
      if (!legacy || (legacy.providerOrderId && legacy.providerOrderId !== session?.id)) {
        throw new DirectPaymentError('direct_session_conflict');
      }
      if (session) validateSession(current, legacy.providerOrderId, session);
      const expiredAt = new Date();
      await tx
        .update(paymentOrders)
        .set({ status: 'expired', providerOrderId: session?.id ?? null, updatedAt: expiredAt })
        .where(eq(paymentOrders.orderId, current.paymentOrderId));
      if (session && !legacy.providerOrderId) {
        await recordStripeCheckoutAttached(tx, legacy, session, expiredAt);
      }
    }
    await releaseDirectOrder(tx, current);
    const [updated] = await tx
      .update(directOrders)
      .set({ status: 'expired', updatedAt: new Date() })
      .where(eq(directOrders.id, current.id))
      .returning();
    return updated;
  });
}

function validateSession(
  order: DirectOrder,
  providerOrderId: string | null,
  session: Stripe.Checkout.Session,
) {
  if (
    session.mode !== 'payment' ||
    session.currency?.toLowerCase() !== 'eur' ||
    session.amount_total !== order.stripeCents ||
    session.client_reference_id !== order.id ||
    session.metadata?.mythoriaDirectOrderId !== order.id ||
    session.metadata.mythoriaAuthorId !== order.authorId ||
    session.metadata.mythoriaOrderId !== order.paymentOrderId ||
    (providerOrderId && providerOrderId !== session.id)
  )
    throw new DirectPaymentError('direct_session_mismatch');
}

async function syncPaidSession(order: DirectOrder, session: Stripe.Checkout.Session) {
  const intentId = stripeId(session.payment_intent);
  if (
    !order.paymentOrderId ||
    !intentId ||
    session.status !== 'complete' ||
    session.payment_status !== 'paid'
  ) {
    throw new DirectPaymentError('direct_payment_unconfirmed');
  }
  return db.transaction(async (tx) => {
    const current = await lockDirectOrder(tx, order.authorId, order.id);
    if (!current) throw new DirectPaymentError('direct_order_not_found', 404);
    const [paymentOrder] = await tx
      .select()
      .from(paymentOrders)
      .where(eq(paymentOrders.orderId, order.paymentOrderId!))
      .for('update');
    if (!paymentOrder) throw new DirectPaymentError('direct_payment_order_not_found', 404);
    validateSession(current, paymentOrder.providerOrderId, session);
    if (paymentOrder.providerPublicId && paymentOrder.providerPublicId !== intentId)
      throw new DirectPaymentError('direct_payment_intent_mismatch');
    const expandedIntent =
      typeof session.payment_intent === 'object' ? session.payment_intent : null;
    const latestCharge =
      expandedIntent && typeof expandedIntent.latest_charge === 'object'
        ? expandedIntent.latest_charge
        : null;
    if (current.capturedAt) {
      return latestCharge ? applyDirectRefund(tx, current, latestCharge) : current;
    }
    // An expired session cannot be paid. Leave any inconsistent provider state for reconciliation.
    if (current.status !== 'pending_payment')
      throw new DirectPaymentError('unexpected_direct_capture');
    const now = new Date();
    if (!paymentOrder.providerOrderId) {
      await recordStripeCheckoutAttached(tx, paymentOrder, session, now);
    }
    const pack = isDirectPackProduct(current.product);
    const method =
      expandedIntent && typeof expandedIntent.payment_method === 'object'
        ? (expandedIntent.payment_method?.type ?? null)
        : null;
    await tx
      .update(paymentOrders)
      .set({
        status: 'completed',
        providerOrderId: session.id,
        providerPublicId: intentId,
        completedAt: now,
        updatedAt: now,
        metadata: {
          ...(paymentOrder.metadata as Record<string, unknown> | null),
          stripe: {
            checkoutSessionId: session.id,
            customerId: stripeId(session.customer),
            paymentIntentId: intentId,
            paymentMethodType: method,
            paymentStatus: session.payment_status,
            livemode: session.livemode,
            amountTotal: session.amount_total,
            currency: session.currency,
            ...(latestCharge?.balance_transaction &&
              typeof latestCharge.balance_transaction === 'object' && {
                feeCents: latestCharge.balance_transaction.fee,
                feeCurrency: latestCharge.balance_transaction.currency,
              }),
            amountSubtotal: session.amount_subtotal,
            totalDetails: session.total_details,
            taxSnapshot: snapshotDirectStripeTax(session),
            customerDetails: session.customer_details,
          },
        },
      })
      .where(eq(paymentOrders.orderId, paymentOrder.orderId));
    await tx.insert(paymentEvents).values({
      orderId: paymentOrder.orderId,
      eventType: 'payment_completed',
      data: {
        provider: 'stripe',
        checkoutSessionId: session.id,
        paymentIntentId: intentId,
        amountCents: current.stripeCents,
      },
    });
    if (pack) await creditDirectPack(tx, current);
    const [updated] = await tx
      .update(directOrders)
      .set({
        status: pack ? 'consumed' : 'ready',
        consumedAt: pack ? now : null,
        expiresAt: null,
        capturedAt: now,
        updatedAt: now,
      })
      .where(eq(directOrders.id, current.id))
      .returning();
    await recordDirectPurchase(tx, {
      orderId: paymentOrder.orderId,
      authorId: current.authorId,
      product: current.product,
      paidCents: current.stripeCents,
      checkoutSessionId: session.id,
      paymentIntentId: intentId,
    });
    return latestCharge ? applyDirectRefund(tx, updated, latestCharge) : updated;
  });
}

function retrieveSession(id: string) {
  return getStripeClient().checkout.sessions.retrieve(id, {
    expand: [
      'payment_intent.payment_method',
      'payment_intent.latest_charge.balance_transaction',
      'total_details.breakdown',
    ],
  });
}

async function syncSession(order: DirectOrder, session: Stripe.Checkout.Session) {
  if (session.status === 'expired') return expireReservedOrder(order, session);
  if (session.payment_status === 'paid') return syncPaidSession(order, session);
  return order;
}

export async function syncDirectStripeOrder(order: DirectOrder, allowCreate = false) {
  if (order.status !== 'pending_payment' || !order.paymentOrderId) {
    return { order: await reconcileLocalDirectOrder(order), checkoutUrl: null };
  }
  const paymentOrder = await externalOrder(order.paymentOrderId);
  if (!paymentOrder) throw new DirectPaymentError('direct_payment_order_not_found', 404);
  try {
    let session: Stripe.Checkout.Session;
    if (paymentOrder.providerOrderId) {
      session = await retrieveSession(paymentOrder.providerOrderId);
    } else {
      const age = Date.now() - order.createdAt.getTime();
      if (!allowCreate && (!order.expiresAt || order.expiresAt.getTime() > Date.now()))
        return { order, checkoutUrl: null };
      // Stripe keeps idempotency results for at least 24 hours. Never recreate an old attempt.
      if (age >= 23 * 60 * 60 * 1000)
        throw new DirectPaymentError('direct_checkout_requires_reconciliation', 503);
      session = await createSession(order, paymentOrder);
    }
    const updated = await syncSession(order, session);
    return {
      order: updated,
      checkoutUrl:
        updated.status === 'pending_payment' && session.status === 'open' ? session.url : null,
    };
  } catch (error) {
    if (
      !paymentOrder.providerOrderId &&
      order.expiresAt &&
      order.expiresAt.getTime() <= Date.now() &&
      error instanceof Stripe.errors.StripeInvalidRequestError &&
      error.param === 'expires_at'
    )
      return { order: await expireReservedOrder(order), checkoutUrl: null };
    throw error;
  }
}

export async function cancelDirectOrder(authorId: string, id: string) {
  const order = await getOwnedDirectOrder(authorId, id);
  if (order.status === 'expired') return order;
  if (order.status === 'ready' && !order.stripeCents) return expireReservedOrder(order);
  if (order.status === 'ready' && order.stripeCents) {
    const refund = await refundExternalDirectOrder({
      orderId: id,
      authorId,
      requestKey: id,
      onlyUnconsumed: true,
    });
    if (refund.status === 'failed' || refund.status === 'canceled') {
      throw new DirectPaymentError('direct_refund_failed', 503);
    }
    return getOwnedDirectOrder(authorId, id);
  }
  if (order.status !== 'pending_payment' || !order.paymentOrderId)
    throw new DirectPaymentError('direct_order_cannot_cancel');
  const synced = await syncDirectStripeOrder(order, true);
  if (synced.order.status === 'expired') return synced.order;
  if (synced.order.status !== 'pending_payment')
    throw new DirectPaymentError('direct_order_cannot_cancel');
  const paymentOrder = await externalOrder(order.paymentOrderId);
  if (!paymentOrder?.providerOrderId) throw new DirectPaymentError('direct_order_cannot_cancel');
  let session: Stripe.Checkout.Session;
  try {
    session = await getStripeClient().checkout.sessions.expire(paymentOrder.providerOrderId);
  } catch (error) {
    if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw error;
    session = await retrieveSession(paymentOrder.providerOrderId);
  }
  const updated = await syncSession(order, session);
  if (updated.status !== 'expired') throw new DirectPaymentError('direct_order_cannot_cancel');
  return updated;
}

async function printSupplierCanRefund(tx: DirectTransaction, order: DirectOrder) {
  if (order.product !== 'print' || order.status !== 'consumed') return true;
  if (!order.actionId) return false;
  const [supplier] = await tx
    .select({ status: printFulfillments.status, vendor: printFulfillments.vendor })
    .from(printFulfillments)
    .where(
      and(
        eq(printFulfillments.printRequestId, order.actionId),
        eq(printFulfillments.authorId, order.authorId),
      ),
    )
    .for('share');
  return Boolean(
    supplier &&
    !supplier.vendor &&
    ![
      'submitting',
      'submitted',
      'uncertain',
      'manual_dispatching',
      'manual_sent',
      'manual_uncertain',
    ].includes(supplier.status),
  );
}

async function applyDirectRefund(
  tx: DirectTransaction,
  current: DirectOrder,
  charge: Stripe.Charge,
) {
  if (charge.currency !== 'eur' || charge.amount !== current.stripeCents) return current;
  if (current.paymentOrderId && charge.amount_refunded > 0) {
    await recordSettledFiscalRefund(tx, {
      orderId: current.paymentOrderId,
      chargeId: charge.id,
      amountRefundedCents: charge.amount_refunded,
    });
  }
  if (charge.amount_refunded <= current.refundedCents) return current;
  if (current.balanceConvertedCents) {
    // An external operator bypassed the application's refund lock.
    directPaymentLogger.error('external_refund_after_balance_conversion', { orderId: current.id });
    return current;
  }
  const full = charge.amount_refunded === current.stripeCents;
  if (full && current.status === 'ready') await releaseDirectOrder(tx, current);
  if (full && current.status === 'consumed' && current.product === 'print') {
    if (await printSupplierCanRefund(tx, current)) {
      await releaseDirectOrder(tx, current);
    } else {
      directPaymentLogger.error('external_print_refund_after_supplier_reservation', {
        orderId: current.id,
      });
    }
  }
  if (full && current.status === 'consumed' && isDirectPackProduct(current.product)) {
    if (await revokeDirectPack(tx, current)) await releaseDirectOrder(tx, current);
  }
  const [updated] = await tx
    .update(directOrders)
    .set({
      refundedCents: charge.amount_refunded,
      ...(full && { status: 'refunded' as const }),
      updatedAt: new Date(),
    })
    .where(eq(directOrders.id, current.id))
    .returning();
  return updated;
}

async function recordDirectRefund(charge: Stripe.Charge, directOrderId: string) {
  const intentId = stripeId(charge.payment_intent);
  if (!intentId) throw new DirectPaymentError('direct_payment_intent_mismatch');
  const [order] = await db
    .select({ order: directOrders })
    .from(directOrders)
    .innerJoin(paymentOrders, eq(paymentOrders.orderId, directOrders.paymentOrderId))
    .where(and(eq(paymentOrders.providerPublicId, intentId), eq(directOrders.id, directOrderId)));
  if (!order) {
    // The refund webhook can arrive before checkout.session.completed.
    const intent = await getStripeClient().paymentIntents.retrieve(intentId);
    const authorId = intent.metadata.mythoriaAuthorId;
    if (!authorId || intent.metadata.mythoriaDirectOrderId !== directOrderId) {
      throw new DirectPaymentError('direct_payment_intent_mismatch');
    }
    const pending = await getOwnedDirectOrder(authorId, directOrderId);
    const sessions = await getStripeClient().checkout.sessions.list({
      payment_intent: intentId,
      limit: 1,
    });
    const sessionId = sessions.data[0]?.id;
    if (!sessionId) throw new DirectPaymentError('direct_session_not_found');
    await syncPaidSession(pending, await retrieveSession(sessionId));
    return;
  }
  await db.transaction(async (tx) => {
    const current = await lockDirectOrder(tx, order.order.authorId, order.order.id);
    if (current) await applyDirectRefund(tx, current, charge);
  });
}

type RefundRow = typeof directOrderRefunds.$inferSelect;

function providerRefundStatus(refund: Stripe.Refund): DirectRefundStatus {
  switch (refund.status) {
    case 'succeeded':
    case 'requires_action':
    case 'failed':
    case 'canceled':
      return refund.status;
    default:
      return 'pending';
  }
}

async function syncDirectRefund(provider: Stripe.Refund, refund: RefundRow, settledAt?: Date) {
  const status = providerRefundStatus(provider);
  if (
    provider.metadata?.mythoriaDirectRefundId !== refund.id ||
    provider.metadata.mythoriaDirectOrderId !== refund.orderId ||
    provider.currency !== 'eur' ||
    provider.amount !== refund.amountCents ||
    (refund.providerRefundId && refund.providerRefundId !== provider.id)
  )
    throw new DirectPaymentError('direct_refund_mismatch');
  if (status === 'succeeded') {
    const chargeId = stripeId(provider.charge);
    if (!chargeId) throw new DirectPaymentError('direct_refund_charge_missing');
    const charge = await getStripeClient().charges.retrieve(chargeId);
    await recordDirectRefund(charge, refund.orderId);
    await paymentService.recordStripeSettledRefunds(charge, [provider], settledAt);
  }
  const [updated] = await db
    .update(directOrderRefunds)
    .set({
      status,
      providerRefundId: provider.id,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(directOrderRefunds.id, refund.id),
        inArray(directOrderRefunds.status, [...openDirectRefundStatuses]),
      ),
    )
    .returning();
  const [stored] = updated
    ? [updated]
    : await db.select().from(directOrderRefunds).where(eq(directOrderRefunds.id, refund.id));
  const row = stored ?? refund;
  return {
    refundId: row.id,
    orderId: row.orderId,
    amountCents: row.amountCents,
    status: row.status,
    providerRefundId: row.providerRefundId,
  };
}

export async function refundExternalDirectOrder(input: {
  orderId: string;
  requestKey: string;
  amountCents?: number;
  actorId?: string;
  authorId?: string;
  onlyUnconsumed?: boolean;
}) {
  const { refund, intentId } = await db.transaction(async (tx) => {
    const [order] = await tx
      .select({ authorId: directOrders.authorId })
      .from(directOrders)
      .where(eq(directOrders.id, input.orderId));
    if (!order || (input.authorId && input.authorId !== order.authorId))
      throw new DirectPaymentError('direct_order_not_found', 404);
    const current = await lockDirectOrder(tx, order.authorId, input.orderId);
    if (!current) throw new DirectPaymentError('direct_order_not_refundable');
    return reserveExternalDirectRefund(tx, current, input);
  });
  return executeDirectRefund(refund, intentId);
}

/** Call with the payment and wallet locks held. The reconciliation job processes this reservation. */
export async function reserveExternalDirectRefund(
  tx: DirectTransaction,
  current: DirectOrder,
  input: {
    requestKey: string;
    amountCents?: number;
    actorId?: string;
    onlyUnconsumed?: boolean;
  },
) {
  if (!current.paymentOrderId) throw new DirectPaymentError('direct_order_not_refundable');
  const [paymentOrder] = await tx
    .select({ intentId: paymentOrders.providerPublicId })
    .from(paymentOrders)
    .where(eq(paymentOrders.orderId, current.paymentOrderId));
  const intentId = paymentOrder?.intentId;
  if (!intentId || !current.capturedAt || current.balanceConvertedCents)
    throw new DirectPaymentError('direct_order_not_refundable');
  const [existing] = await tx
    .select()
    .from(directOrderRefunds)
    .where(
      and(
        eq(directOrderRefunds.orderId, current.id),
        eq(directOrderRefunds.requestKey, input.requestKey),
      ),
    );
  if (existing) {
    if (input.amountCents !== undefined && existing.amountCents !== input.amountCents)
      throw new DirectPaymentError('direct_refund_conflict');
    return { refund: existing, intentId };
  }
  if (current.status !== 'ready' && (current.status !== 'consumed' || input.onlyUnconsumed)) {
    throw new DirectPaymentError('direct_order_not_refundable');
  }
  if (!(await printSupplierCanRefund(tx, current))) {
    throw new DirectPaymentError('direct_print_refund_after_supplier_reservation');
  }
  const [open] = await tx
    .select({
      amount: sql<number>`coalesce(sum(${directOrderRefunds.amountCents}), 0)::int`,
    })
    .from(directOrderRefunds)
    .where(
      and(
        eq(directOrderRefunds.orderId, current.id),
        inArray(directOrderRefunds.status, [...openDirectRefundStatuses]),
      ),
    );
  const available = current.stripeCents - current.refundedCents - open.amount;
  const amount = input.amountCents ?? available;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > available) {
    throw new DirectPaymentError('direct_refund_amount_unavailable', 422);
  }
  if (
    amount === available &&
    isDirectPackProduct(current.product) &&
    (await hasPendingDirectPackSpend(tx, current))
  ) {
    throw new DirectPaymentError('direct_pack_edit_in_progress');
  }
  const [created] = await tx
    .insert(directOrderRefunds)
    .values({
      orderId: current.id,
      requestKey: input.requestKey,
      amountCents: amount,
      actorId: input.actorId,
    })
    .returning();
  return { refund: created, intentId };
}

async function executeDirectRefund(refund: RefundRow, intentId: string) {
  if (refund.status !== 'pending' && refund.status !== 'requires_action') {
    return {
      refundId: refund.id,
      orderId: refund.orderId,
      amountCents: refund.amountCents,
      status: refund.status,
      providerRefundId: refund.providerRefundId,
    };
  }
  const stripe = getStripeClient();
  if (!refund.providerRefundId && Date.now() - refund.createdAt.getTime() >= 23 * 60 * 60 * 1000) {
    throw new DirectPaymentError('direct_refund_requires_reconciliation', 503);
  }
  const providerRefund = refund.providerRefundId
    ? await stripe.refunds.retrieve(refund.providerRefundId)
    : await stripe.refunds.create(
        {
          payment_intent: intentId,
          amount: refund.amountCents,
          metadata: { mythoriaDirectRefundId: refund.id, mythoriaDirectOrderId: refund.orderId },
        },
        { idempotencyKey: `direct-refund:${refund.id}` },
      );
  return syncDirectRefund(providerRefund, refund);
}

export async function reconcileDirectRefunds(limit = 100) {
  const candidates = await db
    .select({ refund: directOrderRefunds, intentId: paymentOrders.providerPublicId })
    .from(directOrderRefunds)
    .innerJoin(directOrders, eq(directOrders.id, directOrderRefunds.orderId))
    .innerJoin(paymentOrders, eq(paymentOrders.orderId, directOrders.paymentOrderId))
    .where(
      and(
        inArray(directOrderRefunds.status, [...openDirectRefundStatuses]),
        lte(directOrderRefunds.updatedAt, new Date(Date.now() - 60_000)),
      ),
    )
    .orderBy(directOrderRefunds.updatedAt)
    .limit(limit);
  let failures = 0;
  for (const candidate of candidates) {
    try {
      if (!candidate.intentId) throw new DirectPaymentError('direct_payment_intent_mismatch');
      await executeDirectRefund(candidate.refund, candidate.intentId);
    } catch (error) {
      failures += 1;
      directPaymentLogger.error('direct_refund_reconciliation_failed', {
        type: error instanceof Error ? error.name : 'unknown',
        orderId: candidate.refund.orderId,
      });
    }
  }
  return { scanned: candidates.length, failures };
}

/** Returns true for events fully handled by the product-order path. */
export async function handleDirectStripeEvent(event: Stripe.Event) {
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired': {
      const payload = event.data.object;
      const orderId = payload.metadata?.mythoriaDirectOrderId;
      if (!orderId) return false;
      const authorId = payload.metadata?.mythoriaAuthorId;
      if (!authorId) throw new DirectPaymentError('direct_session_mismatch');
      const [order, session] = await Promise.all([
        getOwnedDirectOrder(authorId, orderId),
        retrieveSession(payload.id),
      ]);
      if (
        event.type === 'checkout.session.async_payment_failed' &&
        session.payment_status === 'unpaid' &&
        session.status === 'complete'
      ) {
        await expireReservedOrder(order, session);
      } else {
        const settled = await syncSession(order, session);
        if (settled.product === 'print' && settled.status === 'ready' && settled.capturedAt) {
          // Capture has committed. A failed fulfillment is retried independently of Stripe.
          const { fulfillPaidPrint } = await import('@/lib/print/paid-checkout');
          await fulfillPaidPrint(settled.id);
        }
      }
      return true;
    }
    case 'payment_intent.payment_failed':
    case 'payment_intent.succeeded':
      // A PaymentIntent event cannot substitute for matching the finalized Checkout total.
      return Boolean(event.data.object.metadata?.mythoriaDirectOrderId);
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed': {
      const provider = event.data.object;
      const refundId = provider.metadata?.mythoriaDirectRefundId;
      if (!refundId) return false;
      const [refund] = await db
        .select()
        .from(directOrderRefunds)
        .where(eq(directOrderRefunds.id, refundId));
      if (!refund) throw new DirectPaymentError('direct_refund_not_found', 404);
      await syncDirectRefund(
        await getStripeClient().refunds.retrieve(provider.id),
        refund,
        provider.status === 'succeeded' ? new Date(event.created * 1000) : undefined,
      );
      return true;
    }
    case 'charge.refunded': {
      const directOrderId = event.data.object.metadata?.mythoriaDirectOrderId;
      if (directOrderId) await recordDirectRefund(event.data.object, directOrderId);
      // The generic refund handler still maintains fiscal records, referral adjustments, and GA4.
      return false;
    }
    default:
      return false;
  }
}
