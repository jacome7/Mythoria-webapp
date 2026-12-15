import { creditLineCents } from '@/lib/credit-quote';
import Stripe from 'stripe';
import { createHash, randomUUID } from 'node:crypto';
import {
  accrueOrderCommission,
  captureOrderReferral,
  referralLock,
  adjustProviderCommission,
} from './referrals';
import { referralFlags, ReferralError } from '@/lib/referrals/policy';
import { claimPaymentEvent, finishPaymentEvent } from '@/lib/referrals/inbox';
import { referralOutbox } from '@/db/schema/referrals';
import {
  growthMeasurementEnabled,
  snapshotShareFirstPayment,
} from '@/lib/growth/measurement-server';
import { and, count, desc, eq, isNull, ne, sql } from 'drizzle-orm';

import { db } from '../index';
import {
  authors,
  fiscalDocuments,
  paymentEvents,
  paymentMethods,
  paymentOrders,
  analyticsOutbox,
  creditLedger,
  directWalletLedger,
  type AnalyticsConsent,
  type NewAnalyticsOutboxEntry,
  type PaymentOrder,
  type FiscalDocument,
} from '../schema';
import {
  buildCheckoutPayload,
  buildPurchasePayload,
  directEcommerceItem,
  type CreditOrderTotals,
  type GA4CheckoutPayload,
  type GA4PurchasePayload,
} from '../../lib/analytics/ecommerce';
import type { ResolvedServerAnalyticsContext } from '@/lib/analytics/server-context';
import { notificationClient } from '../../lib/notifications/client';
import { conversions, type CreditPackageConversionInput } from '../../lib/openai-ads/events';
import { enqueueAdConversion } from '../../lib/openai-ads/outbox';
import { sanitizeAdContext, type AdContext } from '../../lib/openai-ads/types';
import { creditPackagesService } from './credit-packages';
import { canDownloadFiscalPdf, recordSettledFiscalRefund } from './fiscal-refunds';

type StripeClientConfig = NonNullable<ConstructorParameters<typeof Stripe>[1]>;
// Keep the previous SDK's wire API version until the payment contract is migrated.
const DEFAULT_STRIPE_API_VERSION = '2026-08-26.dahlia';

type PaymentSource = 'stripe';
type StripeLineItem = NonNullable<Stripe.Checkout.SessionCreateParams['line_items']>[number];
type StripeCheckoutLocale = NonNullable<Stripe.Checkout.SessionCreateParams['locale']>;

export interface CreditPackage {
  id: number;
  credits: number;
  price: number;
  popular?: boolean;
  bestValue?: boolean;
  key?: string;
  dbId?: string;
}

export interface CreateOrderRequest {
  userId: string;
  creditPackages: Array<{
    packageId: number;
    quantity: number;
  }>;
  idempotencyKey?: string;
}

export interface CreateStripeCheckoutRequest extends CreateOrderRequest {
  email: string;
  displayName: string;
  phone?: string | null;
  locale?: string;
  successUrl: string;
  cancelUrl: string;
  analyticsSnapshot?: OrderAnalyticsSnapshot;
  analyticsSuppression?: 'consent_missing' | 'session_unavailable';
  emailCampaignRecipientId?: string;
  /** OpenAI Ads request context, stored as `metadata.ads` for the webhook-time `order_created`. */
  adContext?: AdContext | null;
}

export type CalculatedOrderTotals = CreditOrderTotals;

interface StripeCheckoutMetadata {
  stripe?: {
    checkoutSessionId?: string;
    checkoutUrl?: string | null;
    customerId?: string | null;
    paymentIntentId?: string | null;
    invoiceId?: string | null;
    invoiceHostedUrl?: string | null;
    invoicePdf?: string | null;
    livemode?: boolean;
    paymentMethodType?: string | null;
    paymentStatus?: string | null;
    amountSubtotal?: number | null;
    amountTotal?: number | null;
    currency?: string | null;
    totalDetails?: {
      amount_tax?: number | null;
      amount_discount?: number | null;
      amount_shipping?: number | null;
    } | null;
    customerDetails?: unknown;
  };
  orderTotals?: CalculatedOrderTotals;
  direct?: { delivery?: 'mail' | 'ground' };
  creditPackages?: CreateOrderRequest['creditPackages'];
  analytics?: Partial<OrderAnalyticsSnapshot>;
  ads?: AdContext;
  [key: string]: unknown;
}

type ApprovedCampaign = NonNullable<ResolvedServerAnalyticsContext['latestCampaign']>;

interface OrderAnalyticsSnapshot {
  client_id: string;
  session_id: number;
  analytics_storage: 'granted';
  ad_user_data: AnalyticsConsent['adUserData'];
  ad_personalization: AnalyticsConsent['adPersonalization'];
  primary_intent?: string;
  attribution_id: string;
  page_location?: string;
  page_referrer?: string;
  engagement_time_msec: number;
  consent_version: number;
  consent_granted_at: string;
  captured_at: string;
  first_campaign?: ApprovedCampaign;
  latest_campaign?: ApprovedCampaign;
}

export function snapshotOrderAnalytics(
  evidence: ResolvedServerAnalyticsContext,
  capturedAt = new Date(),
): OrderAnalyticsSnapshot | undefined {
  const { context, attributionId, consentVersion, consentGrantedAt } = evidence;
  if (
    !context?.sessionId ||
    !context.engagementTimeMsec ||
    !attributionId ||
    !consentVersion ||
    !consentGrantedAt ||
    consentGrantedAt > capturedAt
  ) {
    return undefined;
  }
  return {
    client_id: context.clientId,
    session_id: context.sessionId,
    analytics_storage: 'granted',
    ad_user_data: context.consent.adUserData,
    ad_personalization: context.consent.adPersonalization,
    primary_intent: context.primaryIntent,
    attribution_id: attributionId,
    page_location: context.pageLocation,
    page_referrer: context.pageReferrer,
    engagement_time_msec: context.engagementTimeMsec,
    consent_version: consentVersion,
    consent_granted_at: consentGrantedAt.toISOString(),
    captured_at: capturedAt.toISOString(),
    first_campaign: evidence.firstCampaign,
    latest_campaign: evidence.latestCampaign,
  };
}

let stripeClient: Stripe | null = null;

export function getStripeClient(): Stripe {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error('STRIPE_SECRET_KEY environment variable is not set');
  }

  if (!stripeClient) {
    stripeClient = new Stripe(secretKey, {
      apiVersion: (process.env.STRIPE_API_VERSION ||
        DEFAULT_STRIPE_API_VERSION) as StripeClientConfig['apiVersion'],
    });
  }

  return stripeClient;
}

function getStripeId(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

function getStripeCreditTaxCode(): string | undefined {
  const taxCode = process.env.STRIPE_CREDIT_TAX_CODE?.trim();
  return taxCode || undefined;
}

export function mapToStripeCheckoutLocale(locale?: string): StripeCheckoutLocale {
  switch (locale?.toLowerCase()) {
    case 'en':
    case 'en-us':
      return 'en';
    case 'pt':
    case 'pt-pt':
      return 'pt';
    case 'es':
    case 'es-es':
      return 'es';
    case 'fr':
    case 'fr-fr':
      return 'fr';
    case 'de':
    case 'de-de':
      return 'de';
    default:
      return 'auto';
  }
}

function mergeMetadata(
  current: PaymentOrder['metadata'],
  updates: StripeCheckoutMetadata,
): StripeCheckoutMetadata {
  const base =
    current && typeof current === 'object' && !Array.isArray(current)
      ? (current as StripeCheckoutMetadata)
      : {};

  return {
    ...base,
    ...updates,
    stripe: {
      ...(base.stripe || {}),
      ...(updates.stripe || {}),
    },
    analytics: {
      ...(base.analytics || {}),
      ...(updates.analytics || {}),
    },
  };
}

/**
 * OpenAI Ads credit-package data for a payment order: the amount Stripe charges (VAT-inclusive,
 * integer cents; Stripe's final total once known) and the GA4-compatible package id and name.
 */
export function buildCreditOrderConversionInput(order: PaymentOrder): CreditPackageConversionInput {
  const metadata = order.metadata as StripeCheckoutMetadata | null;
  const creditBundle = order.creditBundle as { credits?: number } | null;
  const amountTotal = metadata?.stripe?.amountTotal;
  const amountCents = typeof amountTotal === 'number' ? amountTotal : order.amount;
  const items = metadata?.orderTotals?.itemsBreakdown ?? [];
  const credits = metadata?.orderTotals?.totalCredits ?? creditBundle?.credits ?? 0;
  return {
    orderId: order.orderId,
    amountCents: Math.max(0, Math.round(amountCents)),
    currency: (order.currency || 'EUR').toUpperCase(),
    packageKey: items.length
      ? items.map((item) => `credit_package_${item.packageKey || item.packageId}`).join('+')
      : `credit_package_legacy_${credits}`,
    packageName: `${credits} Mythoria Credits`,
    credits,
  };
}

export function buildDirectOrderConversionInput(
  order: PaymentOrder,
): CreditPackageConversionInput | undefined {
  const product = (order.creditBundle as { directProduct?: string })?.directProduct;
  const item = product && directEcommerceItem(product);
  if (
    !item ||
    order.currency.toUpperCase() !== 'EUR' ||
    !Number.isSafeInteger(order.amount) ||
    order.amount <= 0
  )
    return undefined;
  return {
    orderId: order.orderId,
    amountCents: order.amount,
    currency: order.currency.toUpperCase(),
    packageKey: item.item_id,
    packageName: item.item_name,
    credits: 0,
  };
}

function isDirectOrderPayment(order: PaymentOrder) {
  return Boolean(order.creditBundle && Object.hasOwn(order.creditBundle, 'directProduct'));
}

// A stale failure/expiry or asynchronous "processing" callback may race a paid event.
// Check the persisted state in the UPDATE itself, including historical completions.
function unsettledLegacyOrder(orderId: string) {
  return and(
    eq(paymentOrders.orderId, orderId),
    ne(paymentOrders.status, 'completed'),
    isNull(paymentOrders.completedAt),
    sql`not (${paymentOrders.creditBundle} ? 'directProduct')`,
  );
}

type IssuedAllocation = Pick<
  FiscalDocument,
  | 'orderId'
  | 'authorId'
  | 'provider'
  | 'status'
  | 'docNum'
  | 'issuedAt'
  | 'grossTotal'
  | 'netTotal'
  | 'taxTotal'
>;

function invoiceCents(amount: string | null) {
  if (!amount || !/^\d+\.\d{2}$/.test(amount)) return undefined;
  const cents = Number(amount.replace('.', ''));
  return isKnownCents(cents) ? cents : undefined;
}

// Credit invoices use EUR. A completed Stripe charge proves gross, not the VAT split.
function creditTax(
  order: PaymentOrder,
  invoice: IssuedAllocation | undefined,
  gross: number | null | undefined,
  discount: number | null | undefined,
) {
  if (
    !invoice ||
    invoice.provider !== 'keyinvoice' ||
    !invoice.issuedAt ||
    !invoice.docNum ||
    !['issued', 'credit_note_required', 'credit_note_issued'].includes(invoice.status) ||
    invoice.authorId !== order.authorId ||
    invoice.orderId !== order.orderId ||
    order.currency.toUpperCase() !== 'EUR' ||
    !isKnownCents(gross) ||
    (gross !== order.amount && !(isKnownCents(discount) && gross + discount === order.amount))
  )
    return undefined;
  const tax = invoiceCents(invoice.taxTotal);
  const net = invoiceCents(invoice.netTotal);
  if (
    invoiceCents(invoice.grossTotal) !== gross ||
    tax === undefined ||
    net === undefined ||
    net + tax !== gross
  )
    return undefined;
  return tax;
}

/** Deliver one notice per legacy order using the wallet or credit entry actually posted. */
export async function sendLegacyPaymentNotification(order: PaymentOrder) {
  if (order.status !== 'completed' || isDirectOrderPayment(order)) {
    return;
  }
  const [author] = await db.select().from(authors).where(eq(authors.authorId, order.authorId));
  if (!author || author.accountClosedAt) return;
  const [walletEntry] = await db
    .select({ amountCents: directWalletLedger.amountCents })
    .from(directWalletLedger)
    .where(
      and(
        eq(directWalletLedger.authorId, order.authorId),
        eq(directWalletLedger.idempotencyKey, `legacy-payment:${order.orderId}`),
        eq(directWalletLedger.kind, 'grant'),
      ),
    );
  const [legacyEntry] = walletEntry
    ? []
    : await db
        .select({ credits: creditLedger.amount })
        .from(creditLedger)
        .where(
          and(
            eq(creditLedger.authorId, order.authorId),
            eq(creditLedger.purchaseId, order.orderId),
            eq(creditLedger.creditEventType, 'creditPurchase'),
          ),
        )
        .limit(1);
  const funding =
    walletEntry && walletEntry.amountCents > 0
      ? { walletCents: walletEntry.amountCents }
      : legacyEntry && legacyEntry.credits > 0
        ? legacyEntry
        : undefined;
  if (!funding) throw new Error('Legacy payment notice funding could not be verified');
  const result = await notificationClient.sendCreditsAddedNotification({
    email: author.email,
    name: author.displayName,
    preferredLocale: author.preferredLocale,
    authorId: author.authorId,
    source: order.provider,
    entityId: order.orderId,
    ...funding,
  });
  if (!result.success) throw new Error('Legacy payment notice was not accepted');
}

/** Use the issued credit invoice or the captured direct-payment allocation. */
export function buildPaymentOrderPurchasePayload(
  order: PaymentOrder,
  customerType?: 'new' | 'returning',
  invoice?: IssuedAllocation,
): GA4PurchasePayload | undefined {
  const metadata = order.metadata as StripeCheckoutMetadata | null;
  const creditBundle = order.creditBundle as { credits: number; price: number };
  const grossAmountCents = metadata?.stripe?.amountTotal;
  const direct = (order.creditBundle as { directProduct?: string })?.directProduct;
  const directOrder = isDirectOrderPayment(order);
  const tax = directOrder
    ? metadata?.stripe?.totalDetails?.amount_tax
    : creditTax(order, invoice, grossAmountCents, metadata?.stripe?.totalDetails?.amount_discount);
  const shipping = metadata?.stripe?.totalDetails?.amount_shipping;
  if (
    !isKnownCents(grossAmountCents) ||
    grossAmountCents === 0 ||
    !isKnownCents(tax) ||
    !isKnownCents(shipping) ||
    tax + shipping > grossAmountCents ||
    (metadata?.stripe?.currency &&
      metadata.stripe.currency.toUpperCase() !== order.currency.toUpperCase())
  ) {
    return undefined;
  }
  if (directOrder) {
    const item = typeof direct === 'string' && directEcommerceItem(direct);
    if (!item || order.currency.toUpperCase() !== 'EUR' || grossAmountCents !== order.amount) {
      return undefined;
    }
    // Stripe currently charges Ground in the taxable product line without a cash shipping split.
    if (direct === 'print' && metadata?.direct?.delivery === 'ground' && shipping === 0) {
      return undefined;
    }
    const value = (grossAmountCents - tax - shipping) / 100;
    return {
      transaction_id: order.orderId,
      currency: 'EUR',
      value,
      tax: tax / 100,
      ...(shipping > 0 && { shipping: shipping / 100 }),
      customer_type: customerType,
      items: [{ ...item, price: value }],
    };
  }
  const orderTotals: CalculatedOrderTotals =
    Array.isArray(metadata?.orderTotals?.itemsBreakdown) &&
    metadata.orderTotals.itemsBreakdown.length
      ? metadata.orderTotals
      : {
          totalCredits: creditBundle.credits,
          totalAmount: grossAmountCents / 100,
          itemsBreakdown: [
            {
              packageId: 0,
              packageKey: `legacy_${creditBundle.credits}`,
              quantity: 1,
              credits: creditBundle.credits,
              unitPrice: grossAmountCents / 100,
              totalPrice: grossAmountCents / 100,
            },
          ],
        };

  const payload = buildPurchasePayload({
    transactionId: order.orderId,
    currency: order.currency,
    grossAmountCents,
    taxAmountCents: tax,
    shippingAmountCents: shipping,
    customerType,
    orderTotals,
  });
  const paymentMethod = metadata?.stripe?.paymentMethodType?.trim().toLowerCase();
  return {
    ...payload,
    ...(paymentMethod &&
    ['card', 'mb_way', 'revolut_pay', 'apple_pay', 'google_pay'].includes(paymentMethod)
      ? { payment_method: paymentMethod }
      : {}),
  };
}

function isKnownCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function buildOrderAnalyticsEvent(
  order: PaymentOrder,
  eventName: 'begin_checkout' | 'purchase' | 'refund',
  eventId: string,
  occurredAt: Date,
  params: Record<string, unknown>,
): NewAnalyticsOutboxEntry | undefined {
  const analytics = (order.metadata as StripeCheckoutMetadata | null)?.analytics;
  if (
    analytics?.analytics_storage !== 'granted' ||
    !analytics.attribution_id ||
    !analytics.client_id ||
    !analytics.session_id ||
    !analytics.engagement_time_msec ||
    !analytics.consent_version ||
    !analytics.consent_granted_at ||
    !analytics.captured_at
  ) {
    return undefined;
  }
  return {
    dedupeKey: `${eventName}:${eventId}`,
    eventName,
    occurredAt,
    authorId: order.authorId,
    attributionId: analytics.attribution_id,
    clientId: analytics.client_id,
    sessionId: analytics.session_id,
    consent: {
      analyticsStorage: 'granted',
      adUserData: analytics.ad_user_data === 'granted' ? 'granted' : 'denied',
      adPersonalization: analytics.ad_personalization === 'granted' ? 'granted' : 'denied',
    },
    pageLocation: analytics.page_location,
    pageReferrer: analytics.page_referrer,
    engagementTimeMsec: analytics.engagement_time_msec,
    params: {
      ...params,
      ...(analytics.latest_campaign ?? analytics.first_campaign),
      ...(analytics.primary_intent ? { primary_intent: analytics.primary_intent } : {}),
    },
  };
}

export function buildPurchaseAnalyticsOutboxEntry(
  order: PaymentOrder,
  customerType?: 'new' | 'returning',
): NewAnalyticsOutboxEntry | undefined {
  if (!order.completedAt) return undefined;
  if (!isDirectOrderPayment(order)) {
    return buildOrderAnalyticsEvent(order, 'purchase', order.orderId, order.completedAt, {
      transaction_id: order.orderId,
      awaiting_invoice: true,
      ...(customerType && { customer_type: customerType }),
    });
  }
  const payload = buildPaymentOrderPurchasePayload(order, customerType);
  if (!payload) return undefined;
  return buildOrderAnalyticsEvent(order, 'purchase', order.orderId, order.completedAt, {
    ...payload,
  });
}

export function buildCheckoutAnalyticsOutboxEntry(order: PaymentOrder, occurredAt: Date) {
  const metadata = order.metadata as StripeCheckoutMetadata | null;
  const product = (order.creditBundle as { directProduct?: string })?.directProduct;
  const direct = typeof product === 'string' && directEcommerceItem(product);
  const directOrder = isDirectOrderPayment(order);
  const orderTotals = metadata?.orderTotals;
  const items = directOrder
    ? direct
      ? [direct]
      : undefined
    : orderTotals && buildCheckoutPayload(orderTotals, order.currency).items;
  if (!items?.length || order.amount <= 0) return undefined;
  return buildOrderAnalyticsEvent(order, 'begin_checkout', order.orderId, occurredAt, {
    transaction_id: order.orderId,
    currency: order.currency.toUpperCase(),
    ...(!directOrder && { credits_purchased: orderTotals?.totalCredits ?? 0 }),
    // Tax depends on the later Stripe Checkout session. Only send the selection at this stage.
    items: items.map(({ item_id, item_brand, quantity }) => ({ item_id, item_brand, quantity })),
  });
}

export function buildDirectPurchaseAdInput(order: PaymentOrder) {
  const metadata = order.metadata as StripeCheckoutMetadata | null;
  if (
    order.status !== 'completed' ||
    !order.completedAt ||
    metadata?.stripe?.livemode !== true ||
    metadata.stripe.amountTotal !== order.amount
  )
    return undefined;

  const consent = buildOrderAnalyticsEvent(
    order,
    'purchase',
    order.orderId,
    order.completedAt,
    {},
  )?.consent;
  const adContext = sanitizeAdContext(metadata.ads);
  const input = buildDirectOrderConversionInput(order);
  if (consent?.adUserData !== 'granted' || adContext?.adConsent !== 'granted' || !input)
    return undefined;
  return { conversion: conversions.orderCreated(input), adContext, occurredAt: order.completedAt };
}

type AnalyticsTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function enqueuePaymentAnalytics(
  tx: AnalyticsTransaction,
  entry: NewAnalyticsOutboxEntry | undefined,
) {
  if (!entry) return;
  try {
    await tx.transaction(async (analyticsTx) => {
      await analyticsTx.insert(analyticsOutbox).values(entry).onConflictDoNothing();
    });
  } catch (error) {
    console.warn('[Analytics] Payment event enqueue failed', {
      eventName: entry.eventName,
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}

export async function enqueueCheckoutAnalytics(
  tx: AnalyticsTransaction,
  order: PaymentOrder,
  occurredAt: Date,
) {
  const entry = buildCheckoutAnalyticsOutboxEntry(order, occurredAt);
  await enqueuePaymentAnalytics(tx, entry);
  const adContext = sanitizeAdContext((order.metadata as StripeCheckoutMetadata | null)?.ads);
  if (entry?.consent?.adUserData !== 'granted' || adContext?.adConsent !== 'granted') return;
  const input = isDirectOrderPayment(order)
    ? buildDirectOrderConversionInput(order)
    : buildCreditOrderConversionInput(order);
  if (!input) return;
  try {
    await enqueueAdConversion(tx, {
      conversion: conversions.checkoutStarted(input),
      authorId: order.authorId,
      adContext,
      occurredAt,
    });
  } catch (error) {
    console.warn('[Analytics] Checkout ad conversion enqueue failed', {
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}

export async function recordStripeCheckoutAttached(
  tx: AnalyticsTransaction,
  order: PaymentOrder,
  session: Stripe.Checkout.Session,
  attachedAt: Date,
) {
  await tx.insert(paymentEvents).values({
    orderId: order.orderId,
    eventType: 'payment_initiated',
    createdAt: attachedAt,
    data: {
      provider: 'stripe',
      checkoutSessionId: session.id,
      paymentStatus: session.payment_status,
    },
  });
  await enqueueCheckoutAnalytics(tx, order, attachedAt);
}

export function settledStripeRefundEvidence(
  order: PaymentOrder,
  charge: Stripe.Charge,
  refund: Stripe.Refund,
  settledAt?: Date,
) {
  const currency = order.currency.toUpperCase();
  if (
    refund.status !== 'succeeded' ||
    !/^re_[a-zA-Z0-9]+$/.test(refund.id) ||
    getStripeId(refund.charge) !== charge.id ||
    (refund.payment_intent &&
      getStripeId(refund.payment_intent) !== getStripeId(charge.payment_intent)) ||
    refund.currency.toUpperCase() !== currency ||
    charge.currency.toUpperCase() !== currency ||
    !isKnownCents(refund.amount) ||
    refund.amount === 0 ||
    refund.amount > charge.amount
  ) {
    return undefined;
  }
  const occurredAt = settledAt ?? new Date(refund.created * 1000);
  if (!Number.isFinite(occurredAt.getTime())) return undefined;
  const purchase = buildPaymentOrderPurchasePayload(order);
  const full = refund.amount === charge.amount;
  const stripe = (order.metadata as StripeCheckoutMetadata | null)?.stripe;
  const known = purchase && stripe?.amountTotal === charge.amount;
  const netCents =
    known && full
      ? Math.round(purchase.value * 100)
      : known && purchase.tax === 0 && !purchase.shipping
        ? refund.amount
        : undefined;
  const allocation =
    netCents === undefined || !purchase
      ? undefined
      : {
          netCents,
          taxCents: full ? Math.round(purchase.tax * 100) : 0,
          shippingCents: full ? Math.round((purchase.shipping ?? 0) * 100) : 0,
        };
  return {
    data: {
      provider: 'stripe',
      recordType: 'settled_refund',
      refundId: refund.id,
      chargeId: charge.id,
      amountCents: refund.amount,
      currency,
      occurredAt: occurredAt.toISOString(),
      ...allocation,
    },
    analytics:
      !isDirectOrderPayment(order) && stripe?.amountTotal === charge.amount
        ? buildOrderAnalyticsEvent(order, 'refund', refund.id, occurredAt, {
            transaction_id: order.orderId,
            awaiting_invoice: true,
            refund_cents: refund.amount,
          })
        : allocation &&
          buildOrderAnalyticsEvent(order, 'refund', refund.id, occurredAt, {
            transaction_id: order.orderId,
            currency,
            value: allocation.netCents / 100,
            tax: allocation.taxCents / 100,
            shipping: allocation.shippingCents / 100,
            ...(full && { items: purchase?.items }),
          }),
  };
}

export function buildStripeCheckoutLineItems(
  itemsBreakdown: CalculatedOrderTotals['itemsBreakdown'],
): StripeLineItem[] {
  const taxCode = getStripeCreditTaxCode();

  return itemsBreakdown.map((item) => {
    const productData: {
      name: string;
      metadata: Record<string, string>;
      tax_code?: string;
    } = {
      name: `${item.credits} Mythoria Credits`,
      metadata: {
        mythoriaPackageId: String(item.packageId),
      },
    };

    if (taxCode) {
      productData.tax_code = taxCode;
    }

    return {
      quantity: item.quantity,
      price_data: {
        currency: 'eur',
        unit_amount: Math.round(item.unitPrice * 100),
        tax_behavior: 'inclusive',
        product_data: productData,
      },
    };
  });
}

async function retrieveExpandedCheckoutSession(
  sessionId: string,
): Promise<Stripe.Checkout.Session> {
  return getStripeClient().checkout.sessions.retrieve(sessionId, {
    expand: ['payment_intent.payment_method', 'invoice'],
  });
}

function getExpandedInvoice(session: Stripe.Checkout.Session): Stripe.Invoice | null {
  return session.invoice && typeof session.invoice !== 'string' ? session.invoice : null;
}

function getExpandedPaymentIntent(session: Stripe.Checkout.Session): Stripe.PaymentIntent | null {
  return session.payment_intent && typeof session.payment_intent !== 'string'
    ? session.payment_intent
    : null;
}

function getExpandedPaymentMethod(
  paymentIntent: Stripe.PaymentIntent | null,
): Stripe.PaymentMethod | null {
  if (!paymentIntent?.payment_method || typeof paymentIntent.payment_method === 'string') {
    return null;
  }

  if ('deleted' in paymentIntent.payment_method) {
    return null;
  }

  return paymentIntent.payment_method;
}

export const paymentService = {
  async getCreditPackages(): Promise<CreditPackage[]> {
    const dbPackages = await creditPackagesService.getActiveCreditPackages();

    return dbPackages.map((pkg, index) => ({
      id: index + 1,
      credits: pkg.credits,
      price: parseFloat(pkg.price),
      popular: pkg.popular,
      bestValue: pkg.bestValue,
      key: pkg.key,
      dbId: pkg.id,
    }));
  },

  async getCreditPackage(id: number): Promise<CreditPackage | undefined> {
    const packages = await this.getCreditPackages();
    return packages.find((pkg) => pkg.id === id);
  },

  async calculateOrderTotal(
    packages: Array<{ packageId: number; quantity: number }>,
  ): Promise<CalculatedOrderTotals> {
    let totalCredits = 0;
    let totalCents = 0;
    const itemsBreakdown: CalculatedOrderTotals['itemsBreakdown'] = [];

    for (const item of packages) {
      const pkg = await this.getCreditPackage(item.packageId);
      if (!pkg) {
        throw new Error(`Invalid package ID: ${item.packageId}`);
      }

      const itemCents = creditLineCents(pkg.price, item.quantity);
      const itemTotalCredits = pkg.credits * item.quantity;

      totalCredits += itemTotalCredits;
      totalCents += itemCents;

      itemsBreakdown.push({
        packageId: item.packageId,
        packageKey: pkg.key,
        quantity: item.quantity,
        credits: pkg.credits,
        unitPrice: pkg.price,
        totalPrice: itemCents / 100,
      });
    }

    return {
      totalCredits,
      totalAmount: totalCents / 100,
      itemsBreakdown,
    };
  },

  async findOrCreateStripeCustomer(
    stripe: Stripe,
    customerData: {
      authorId: string;
      email: string;
      displayName: string;
      phone?: string | null;
    },
  ): Promise<string> {
    const existingCustomers = await stripe.customers.list({
      email: customerData.email,
      limit: 10,
    });

    const exactCustomer = existingCustomers.data.find(
      (customer) => customer.metadata?.mythoriaAuthorId === customerData.authorId,
    );

    if (exactCustomer) {
      return exactCustomer.id;
    }

    const [sameEmailCustomer] = existingCustomers.data;
    if (sameEmailCustomer && !sameEmailCustomer.deleted) {
      await stripe.customers.update(sameEmailCustomer.id, {
        name: customerData.displayName,
        phone: customerData.phone || undefined,
        metadata: {
          ...sameEmailCustomer.metadata,
          mythoriaAuthorId: customerData.authorId,
        },
      });
      return sameEmailCustomer.id;
    }

    const customer = await stripe.customers.create({
      email: customerData.email,
      name: customerData.displayName,
      phone: customerData.phone || undefined,
      metadata: {
        mythoriaAuthorId: customerData.authorId,
      },
    });

    return customer.id;
  },

  async createStripeCheckoutSession(checkoutData: CreateStripeCheckoutRequest): Promise<{
    order: PaymentOrder;
    checkoutSession: Stripe.Checkout.Session;
    ecommerce: GA4CheckoutPayload;
  }> {
    const stripe = getStripeClient();
    let orderTotals = await this.calculateOrderTotal(checkoutData.creditPackages);
    const amountInCents = Math.round(orderTotals.totalAmount * 100);
    let customerId = await this.findOrCreateStripeCustomer(stripe, {
      authorId: checkoutData.userId,
      email: checkoutData.email,
      displayName: checkoutData.displayName,
      phone: checkoutData.phone,
    });

    const attemptId = checkoutData.idempotencyKey || randomUUID();
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          packages: checkoutData.creditPackages,
          locale: checkoutData.locale,
          successUrl: checkoutData.successUrl,
          cancelUrl: checkoutData.cancelUrl,
        }),
      )
      .digest('hex');
    const adContext =
      checkoutData.analyticsSnapshot?.ad_user_data === 'granted'
        ? sanitizeAdContext(checkoutData.adContext)
        : undefined;
    const order = await db.transaction(async (tx) => {
      await referralLock(tx, `checkout:${checkoutData.userId}:${attemptId}`);
      const [existing] = await tx
        .select()
        .from(paymentOrders)
        .where(
          and(
            eq(paymentOrders.authorId, checkoutData.userId),
            eq(paymentOrders.checkoutAttemptId, attemptId),
          ),
        );
      if (existing) {
        if (existing.checkoutRequestHash !== requestHash)
          throw new ReferralError('checkout_attempt_conflict', 409);
        return existing;
      }
      const [created] = await tx
        .insert(paymentOrders)
        .values({
          checkoutAttemptId: attemptId,
          checkoutRequestHash: requestHash,
          authorId: checkoutData.userId,
          amount: amountInCents,
          currency: 'EUR',
          status: 'pending',
          provider: 'stripe',
          emailCampaignRecipientId: checkoutData.emailCampaignRecipientId,
          creditBundle: {
            credits: orderTotals.totalCredits,
            price: orderTotals.totalAmount,
          },
          metadata: {
            orderTotals,
            creditPackages: checkoutData.creditPackages,
            ...(checkoutData.analyticsSnapshot
              ? { analytics: checkoutData.analyticsSnapshot }
              : { analytics_suppression: checkoutData.analyticsSuppression ?? 'consent_missing' }),
            ...(adContext ? { ads: adContext } : {}),
            stripe: {
              customerId,
            },
          },
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        })
        .returning();

      await tx.insert(paymentEvents).values({
        orderId: created.orderId,
        eventType: 'order_created',
        data: {
          provider: 'stripe',
          orderTotals,
          creditPackages: checkoutData.creditPackages,
        },
      });
      if (referralFlags().program) await captureOrderReferral(tx, created);
      return created;
    });
    const stored = order.metadata as {
      orderTotals?: CalculatedOrderTotals;
      stripe?: { customerId?: string };
    };
    orderTotals = stored.orderTotals || orderTotals;
    customerId = stored.stripe?.customerId || customerId;
    if (order.providerOrderId) {
      const checkoutSession = await stripe.checkout.sessions.retrieve(order.providerOrderId);
      return {
        order,
        checkoutSession,
        ecommerce: buildCheckoutPayload(orderTotals, order.currency),
      };
    }
    if (order.createdAt.getTime() < Date.now() - 23 * 3600000)
      throw new ReferralError('checkout_attempt_expired', 409);

    try {
      const checkoutSession = await stripe.checkout.sessions.create(
        {
          mode: 'payment',
          customer: customerId,
          client_reference_id: order.orderId,
          billing_address_collection: 'auto',
          customer_update: {
            address: 'auto',
            name: 'auto',
          },
          phone_number_collection: {
            enabled: true,
          },
          tax_id_collection: {
            enabled: true,
          },
          automatic_tax: {
            enabled: true,
          },
          line_items: buildStripeCheckoutLineItems(orderTotals.itemsBreakdown),
          locale: mapToStripeCheckoutLocale(checkoutData.locale),
          success_url: checkoutData.successUrl,
          cancel_url: checkoutData.cancelUrl,
          metadata: {
            mythoriaOrderId: order.orderId,
            mythoriaAuthorId: checkoutData.userId,
            credits: String(orderTotals.totalCredits),
          },
          payment_intent_data: {
            metadata: {
              mythoriaOrderId: order.orderId,
              mythoriaAuthorId: checkoutData.userId,
              credits: String(orderTotals.totalCredits),
            },
          },
        },
        {
          idempotencyKey: `mythoria-checkout-${order.orderId}`,
        },
      );

      const persistedOrder = await db.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(paymentOrders)
          .where(eq(paymentOrders.orderId, order.orderId))
          .for('update');
        if (!current) throw new Error('Stripe Checkout order is missing');
        if (current.providerOrderId) return current;
        const attachedAt = new Date();
        const metadata = mergeMetadata(current.metadata, {
          stripe: {
            checkoutSessionId: checkoutSession.id,
            checkoutUrl: checkoutSession.url,
            customerId,
            paymentStatus: checkoutSession.payment_status,
          },
        });
        const [updatedOrder] = await tx
          .update(paymentOrders)
          .set({
            providerOrderId: checkoutSession.id,
            providerPublicId: current.providerPublicId ?? checkoutSession.id,
            metadata,
            updatedAt: attachedAt,
            expiresAt: checkoutSession.expires_at
              ? new Date(checkoutSession.expires_at * 1000)
              : current.expiresAt,
          })
          .where(eq(paymentOrders.orderId, order.orderId))
          .returning();
        await recordStripeCheckoutAttached(tx, updatedOrder, checkoutSession, attachedAt);
        return updatedOrder;
      });
      return {
        order: persistedOrder,
        checkoutSession,
        ecommerce: buildCheckoutPayload(orderTotals, persistedOrder.currency || 'EUR'),
      };
    } catch (error) {
      await this.updateOrderStatus(order.orderId, 'failed');
      await db.insert(paymentEvents).values({
        orderId: order.orderId,
        eventType: 'payment_failed',
        data: {
          provider: 'stripe',
          error: error instanceof Error ? error.message : 'Unknown Stripe checkout error',
        },
      });
      throw error;
    }
  },

  async getOrderByStripeSessionId(sessionId: string) {
    const [order] = await db
      .select()
      .from(paymentOrders)
      .where(
        and(eq(paymentOrders.provider, 'stripe'), eq(paymentOrders.providerOrderId, sessionId)),
      );

    return order;
  },

  async getOrderByStripePaymentIntentId(paymentIntentId: string) {
    const [order] = await db
      .select()
      .from(paymentOrders)
      .where(
        and(
          eq(paymentOrders.provider, 'stripe'),
          eq(paymentOrders.providerPublicId, paymentIntentId),
        ),
      );

    return order;
  },

  async getOrderForAuthorByStripeSessionId(authorId: string, sessionId: string) {
    const [order] = await db
      .select()
      .from(paymentOrders)
      .where(
        and(
          eq(paymentOrders.provider, 'stripe'),
          eq(paymentOrders.authorId, authorId),
          eq(paymentOrders.providerOrderId, sessionId),
        ),
      );

    return order;
  },

  async updateOrderStatus(orderId: string, status: PaymentOrder['status']) {
    const [updatedOrder] = await db
      .update(paymentOrders)
      .set({
        status,
        updatedAt: new Date(),
      })
      .where(eq(paymentOrders.orderId, orderId))
      .returning();

    return updatedOrder;
  },

  async constructStripeWebhookEvent(
    payload: string | Buffer,
    signature: string,
  ): Promise<Stripe.Event> {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET environment variable is not set');
    }

    return getStripeClient().webhooks.constructEventAsync(payload, signature, webhookSecret);
  },

  async processStripeWebhook(event: Stripe.Event): Promise<{ success: boolean; message: string }> {
    try {
      const attempt = await claimPaymentEvent(event);
      if (attempt === null) return { success: true, message: 'Already processed' };
      const result = await this.dispatchStripeWebhook(event);
      if (!(await finishPaymentEvent(event.id, attempt, result.success)))
        return { success: false, message: 'Payment event processing failed' };
      return result;
    } catch {
      return { success: false, message: 'Payment event processing failed' };
    }
  },

  async dispatchStripeWebhook(event: Stripe.Event): Promise<{ success: boolean; message: string }> {
    try {
      switch (event.type) {
        case 'checkout.session.completed':
          await this.handleStripeCheckoutCompleted(
            event.data.object as Stripe.Checkout.Session,
            event.id,
          );
          return { success: true, message: 'Stripe checkout session completed' };

        case 'checkout.session.async_payment_succeeded':
          await this.handleStripeCheckoutCompleted(
            event.data.object as Stripe.Checkout.Session,
            event.id,
          );
          return { success: true, message: 'Stripe async checkout payment completed' };

        case 'checkout.session.async_payment_failed':
          await this.handleStripeCheckoutFailed(
            event.data.object as Stripe.Checkout.Session,
            'checkout.session.async_payment_failed',
            event.id,
          );
          return { success: true, message: 'Stripe async checkout payment failed' };

        case 'checkout.session.expired':
          await this.handleStripeCheckoutExpired(
            event.data.object as Stripe.Checkout.Session,
            event.id,
          );
          return { success: true, message: 'Stripe checkout session expired' };

        case 'payment_intent.succeeded':
          await this.handleStripePaymentIntentSucceeded(
            event.data.object as Stripe.PaymentIntent,
            event.id,
          );
          return { success: true, message: 'Stripe payment intent succeeded' };

        case 'payment_intent.payment_failed':
          await this.handleStripePaymentIntentFailed(
            event.data.object as Stripe.PaymentIntent,
            event.id,
          );
          return { success: true, message: 'Stripe payment intent failed' };

        case 'charge.refunded': {
          const charge = event.data.object;
          await this.recordStripeChargeEvent(charge, 'refund_completed', event.id);
          await this.reconcileReferralCharge(charge.id, event.id);
          const refunds =
            charge.refunds && !charge.refunds.has_more
              ? charge.refunds.data
              : await getStripeClient()
                  .refunds.list({ charge: charge.id, limit: 100 })
                  .autoPagingToArray({ limit: 10_000 });
          await this.recordStripeSettledRefunds(charge, refunds);
          return { success: true, message: 'Stripe charge refund recorded' };
        }

        case 'refund.created':
        case 'refund.updated': {
          const refund = event.data.object;
          const chargeId = getStripeId(refund.charge);
          if (refund.status === 'succeeded' && chargeId) {
            const charge = await getStripeClient().charges.retrieve(chargeId);
            await this.recordStripeSettledRefunds(charge, [refund], new Date(event.created * 1000));
          }
          return { success: true, message: 'Stripe refund event recorded' };
        }

        case 'charge.dispute.created':
          await this.reconcileReferralCharge(
            getStripeId((event.data.object as Stripe.Dispute).charge)!,
            event.id,
          );
          await this.recordStripeDisputeEvent(event.data.object as Stripe.Dispute, event.id);
          return { success: true, message: 'Stripe charge dispute recorded' };

        case 'charge.dispute.closed':
          await this.reconcileReferralCharge(
            getStripeId((event.data.object as Stripe.Dispute).charge)!,
            event.id,
          );
          return { success: true, message: 'Stripe charge dispute resolved' };

        default:
          console.log(`Unhandled Stripe webhook event: ${event.type}`);
          return { success: true, message: `Unhandled event: ${event.type}` };
      }
    } catch (error) {
      console.error('Stripe webhook processing error', {
        error: error instanceof Error ? error.name : 'unknown',
      });
      return { success: false, message: error instanceof Error ? error.message : 'Unknown error' };
    }
  },

  async reconcileReferralCharge(chargeId: string, eventId: string) {
    // Serialize provider reads as well as ledger writes so a stale response cannot
    // overwrite a newer dispute result from another webhook worker.
    return db.transaction(async (guard) => {
      await referralLock(guard, `provider-charge:${chargeId}`);
      const stripe = getStripeClient();
      const charge = await stripe.charges.retrieve(chargeId);
      const intentId = getStripeId(charge.payment_intent);
      if (!intentId) return;
      const order = await this.getOrderByStripePaymentIntentId(intentId);
      if (!order) throw new ReferralError('order_not_found_for_provider_event', 409);
      const disputes = await stripe.disputes.list({ charge: chargeId, limit: 100 });
      await adjustProviderCommission({
        orderId: order.orderId,
        eventId,
        objectId: chargeId,
        refundedGross: charge.amount_refunded,
        lostDisputeGross: disputes.data
          .filter((d) => d.status === 'lost')
          .reduce((sum, d) => sum + d.amount, 0),
        disputeOpen: disputes.data.some(
          (d) => !['won', 'lost', 'warning_closed'].includes(d.status),
        ),
      });
    });
  },

  async handleStripeCheckoutCompleted(
    sessionEvent: Pick<Stripe.Checkout.Session, 'id'>,
    stripeEventId?: string,
  ) {
    const session = await retrieveExpandedCheckoutSession(sessionEvent.id);
    const order = await this.getOrderByStripeSessionId(session.id);
    if (!order) {
      throw new Error(`Stripe order not found: ${session.id}`);
    }
    if (order.status === 'completed' || order.completedAt || isDirectOrderPayment(order)) return;
    if (
      session.mode !== 'payment' ||
      session.currency?.toUpperCase() !== order.currency.toUpperCase() ||
      (session.client_reference_id && session.client_reference_id !== order.orderId) ||
      (session.metadata?.mythoriaOrderId && session.metadata.mythoriaOrderId !== order.orderId) ||
      (session.metadata?.mythoriaAuthorId &&
        session.metadata.mythoriaAuthorId !== order.authorId) ||
      (session.payment_status === 'paid' &&
        (session.status !== 'complete' ||
          !getStripeId(session.payment_intent) ||
          !isKnownCents(session.amount_total) ||
          session.amount_total <= 0 ||
          session.amount_subtotal !== order.amount))
    )
      throw new Error('Stripe checkout requires reconciliation');

    await db.insert(paymentEvents).values({
      orderId: order.orderId,
      eventType: 'webhook_received',
      data: {
        provider: 'stripe',
        stripeEventId,
        type: 'checkout.session.completed',
        session,
      },
      createdAt: new Date(),
    });

    // Stripe's authoritative final total includes tax, shipping and discounts.
    // Order ownership and session identity are checked above; never estimate commission.

    const paymentIntentId = getStripeId(session.payment_intent);
    const invoiceId = getStripeId(session.invoice);

    if (session.payment_status !== 'paid') {
      const metadata = mergeMetadata(order.metadata, {
        stripe: {
          checkoutSessionId: session.id,
          customerId: getStripeId(session.customer),
          paymentIntentId,
          invoiceId,
          paymentStatus: session.payment_status,
          livemode: session.livemode,
          amountSubtotal: session.amount_subtotal,
          amountTotal: session.amount_total,
          currency: session.currency,
          totalDetails: session.total_details,
          customerDetails: session.customer_details,
        },
      });

      await db
        .update(paymentOrders)
        .set({
          status: 'processing',
          providerPublicId: paymentIntentId || order.providerPublicId,
          metadata,
          updatedAt: new Date(),
        })
        .where(unsettledLegacyOrder(order.orderId));

      return;
    }

    const expandedInvoice = getExpandedInvoice(session);
    let invoiceHostedUrl = expandedInvoice?.hosted_invoice_url || null;
    let invoicePdf = expandedInvoice?.invoice_pdf || null;

    if (invoiceId && !expandedInvoice) {
      try {
        const invoice = await getStripeClient().invoices.retrieve(invoiceId);
        invoiceHostedUrl = invoice.hosted_invoice_url || null;
        invoicePdf = invoice.invoice_pdf || null;
      } catch (error) {
        console.error('Failed to retrieve Stripe invoice', {
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
    }

    const paymentIntent = getExpandedPaymentIntent(session);
    const paymentMethod = getExpandedPaymentMethod(paymentIntent);
    const paymentMethodType =
      paymentMethod?.type || paymentIntent?.payment_method_types?.[0] || null;
    const paymentMethodData =
      paymentMethod?.type === 'card' && paymentMethod.card
        ? {
            type: 'card',
            providerRef: paymentMethod.id,
            brand: paymentMethod.card.brand,
            last4: paymentMethod.card.last4,
            exp_month: String(paymentMethod.card.exp_month),
            exp_year: String(paymentMethod.card.exp_year),
            billing_details: paymentMethod.billing_details,
          }
        : undefined;

    const metadata = mergeMetadata(order.metadata, {
      stripe: {
        checkoutSessionId: session.id,
        customerId: getStripeId(session.customer),
        paymentIntentId,
        invoiceId,
        invoiceHostedUrl,
        invoicePdf,
        paymentMethodType,
        paymentStatus: session.payment_status,
        livemode: session.livemode,
        amountSubtotal: session.amount_subtotal,
        amountTotal: session.amount_total,
        currency: session.currency,
        totalDetails: session.total_details,
        customerDetails: session.customer_details,
      },
    });

    const [updatedOrder] = await db
      .update(paymentOrders)
      .set({
        providerPublicId: paymentIntentId || order.providerPublicId,
        metadata,
        updatedAt: new Date(),
      })
      .where(unsettledLegacyOrder(order.orderId))
      .returning();

    if (!updatedOrder) return;
    await this.completeOrder(updatedOrder, {
      source: 'stripe',
      paymentMethodData,
    });
  },

  async handleStripeCheckoutFailed(
    session: Stripe.Checkout.Session,
    eventType: string,
    stripeEventId?: string,
  ) {
    const order = await this.getOrderByStripeSessionId(session.id);
    if (!order || order.status === 'completed') return;

    const metadata = mergeMetadata(order.metadata, {
      stripe: {
        checkoutSessionId: session.id,
        customerId: getStripeId(session.customer),
        paymentIntentId: getStripeId(session.payment_intent),
        invoiceId: getStripeId(session.invoice),
        paymentStatus: session.payment_status,
        amountSubtotal: session.amount_subtotal,
        amountTotal: session.amount_total,
        currency: session.currency,
        totalDetails: session.total_details,
        customerDetails: session.customer_details,
      },
    });

    await db
      .update(paymentOrders)
      .set({
        status: 'failed',
        metadata,
        updatedAt: new Date(),
      })
      .where(unsettledLegacyOrder(order.orderId));

    await db.insert(paymentEvents).values({
      orderId: order.orderId,
      eventType: 'payment_failed',
      data: {
        provider: 'stripe',
        stripeEventId,
        type: eventType,
        session,
      },
    });
  },

  async handleStripeCheckoutExpired(session: Stripe.Checkout.Session, stripeEventId?: string) {
    const order = await this.getOrderByStripeSessionId(session.id);
    if (!order || order.status === 'completed') return;

    const metadata = mergeMetadata(order.metadata, {
      stripe: {
        checkoutSessionId: session.id,
        paymentStatus: session.payment_status,
      },
    });

    await db
      .update(paymentOrders)
      .set({
        status: 'expired',
        metadata,
        updatedAt: new Date(),
      })
      .where(unsettledLegacyOrder(order.orderId));

    await db.insert(paymentEvents).values({
      orderId: order.orderId,
      eventType: 'payment_cancelled',
      data: {
        provider: 'stripe',
        stripeEventId,
        type: 'checkout.session.expired',
        session,
      },
    });
  },

  async handleStripePaymentIntentSucceeded(
    paymentIntent: Stripe.PaymentIntent,
    stripeEventId?: string,
  ) {
    const orderId = paymentIntent.metadata?.mythoriaOrderId;
    let order: PaymentOrder | undefined;

    if (orderId) {
      [order] = await db.select().from(paymentOrders).where(eq(paymentOrders.orderId, orderId));
    } else {
      order = await this.getOrderByStripePaymentIntentId(paymentIntent.id);
    }

    if (!order || order.status === 'completed') return;

    if (order.providerOrderId) {
      await this.handleStripeCheckoutCompleted({ id: order.providerOrderId }, stripeEventId);
      return;
    }

    if (
      paymentIntent.status !== 'succeeded' ||
      paymentIntent.currency.toUpperCase() !== order.currency.toUpperCase() ||
      paymentIntent.amount_received !== order.amount ||
      order.amount <= 0 ||
      (order.providerPublicId && order.providerPublicId !== paymentIntent.id) ||
      (paymentIntent.metadata?.mythoriaAuthorId &&
        paymentIntent.metadata.mythoriaAuthorId !== order.authorId)
    )
      throw new Error('Stripe intent requires reconciliation');

    const metadata = mergeMetadata(order.metadata, {
      stripe: {
        paymentIntentId: paymentIntent.id,
        paymentStatus: paymentIntent.status,
        livemode: paymentIntent.livemode,
        amountTotal: paymentIntent.amount_received,
        currency: paymentIntent.currency,
        paymentMethodType: paymentIntent.payment_method_types?.[0] || null,
      },
    });

    const [updatedOrder] = await db
      .update(paymentOrders)
      .set({
        providerPublicId: paymentIntent.id,
        metadata,
        updatedAt: new Date(),
      })
      .where(unsettledLegacyOrder(order.orderId))
      .returning();

    if (!updatedOrder) return;
    await this.completeOrder(updatedOrder, {
      source: 'stripe',
    });
  },

  async handleStripePaymentIntentFailed(
    paymentIntent: Stripe.PaymentIntent,
    stripeEventId?: string,
  ) {
    const orderId = paymentIntent.metadata?.mythoriaOrderId;
    let order: PaymentOrder | undefined;

    if (orderId) {
      [order] = await db.select().from(paymentOrders).where(eq(paymentOrders.orderId, orderId));
    } else {
      order = await this.getOrderByStripePaymentIntentId(paymentIntent.id);
    }

    if (!order || order.status === 'completed') return;

    const metadata = mergeMetadata(order.metadata, {
      stripe: {
        paymentIntentId: paymentIntent.id,
        paymentStatus: paymentIntent.status,
        paymentMethodType: paymentIntent.payment_method_types?.[0] || null,
      },
    });

    await db
      .update(paymentOrders)
      .set({
        status: 'failed',
        providerPublicId: paymentIntent.id,
        metadata,
        updatedAt: new Date(),
      })
      .where(unsettledLegacyOrder(order.orderId));

    await db.insert(paymentEvents).values({
      orderId: order.orderId,
      eventType: 'payment_failed',
      data: {
        provider: 'stripe',
        stripeEventId,
        type: 'payment_intent.payment_failed',
        paymentIntent,
      },
    });
  },

  async recordStripeChargeEvent(
    charge: Stripe.Charge,
    eventType: 'refund_completed' | 'refund_initiated',
    stripeEventId?: string,
  ) {
    const paymentIntentId = getStripeId(charge.payment_intent);
    if (!paymentIntentId) return;

    const order = await this.getOrderByStripePaymentIntentId(paymentIntentId);
    if (!order) return;

    await db.transaction(async (tx) => {
      if (eventType === 'refund_completed') {
        await recordSettledFiscalRefund(tx, {
          orderId: order.orderId,
          chargeId: charge.id,
          amountRefundedCents: charge.amount_refunded,
        });
        if (stripeEventId) {
          const [recorded] = await tx
            .select({ id: paymentEvents.eventId })
            .from(paymentEvents)
            .where(
              and(
                eq(paymentEvents.orderId, order.orderId),
                eq(paymentEvents.eventType, eventType),
                sql`${paymentEvents.data}->>'stripeEventId' = ${stripeEventId}`,
              ),
            )
            .limit(1);
          if (recorded) return;
        }
      }
      await tx.insert(paymentEvents).values({
        orderId: order.orderId,
        eventType,
        data: {
          provider: 'stripe',
          stripeEventId,
          charge,
        },
      });
    });
  },

  async recordStripeSettledRefunds(
    charge: Stripe.Charge,
    refunds: Stripe.Refund[],
    settledAt?: Date,
  ) {
    const intentId = getStripeId(charge.payment_intent);
    if (!intentId || refunds.length === 0) return;
    const order = await this.getOrderByStripePaymentIntentId(intentId);
    if (!order) {
      // A Mythoria refund can precede the capture callback that associates the intent.
      if (charge.metadata?.mythoriaOrderId) throw new Error('Stripe refund awaiting capture');
      return;
    }
    if (order.status !== 'completed') throw new Error('Stripe refund awaiting capture');
    await db.transaction(async (tx) => {
      await referralLock(tx, `settled-refund:${order.orderId}`);
      for (const refund of refunds) {
        const evidence = settledStripeRefundEvidence(order, charge, refund, settledAt);
        if (!evidence) continue;
        const [recorded] = await tx
          .select({ eventId: paymentEvents.eventId })
          .from(paymentEvents)
          .where(
            and(
              eq(paymentEvents.orderId, order.orderId),
              eq(paymentEvents.eventType, 'refund_completed'),
              sql`${paymentEvents.data}->>'refundId' = ${evidence.data.refundId}`,
            ),
          )
          .limit(1);
        if (recorded) continue;
        await tx.insert(paymentEvents).values({
          orderId: order.orderId,
          eventType: 'refund_completed',
          data: evidence.data,
        });
        await enqueuePaymentAnalytics(tx, evidence.analytics);
      }
    });
  },

  async recordStripeDisputeEvent(dispute: Stripe.Dispute, stripeEventId?: string) {
    const paymentIntentId = getStripeId(dispute.payment_intent);
    if (!paymentIntentId) return;

    const order = await this.getOrderByStripePaymentIntentId(paymentIntentId);
    if (!order) return;

    await db.insert(paymentEvents).values({
      orderId: order.orderId,
      eventType: 'refund_initiated',
      data: {
        provider: 'stripe',
        stripeEventId,
        dispute,
      },
    });

    try {
      const { fiscalDocumentService } = await import('./fiscal-documents');
      await fiscalDocumentService.recordFiscalEventForOrder(order.orderId, 'dispute_created', {
        provider: 'stripe',
        stripeEventId,
        dispute,
      });
    } catch (error) {
      console.error('Failed to record fiscal dispute event', {
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  },

  async completeOrder(
    order: PaymentOrder,
    options: {
      source: PaymentSource;
      paymentMethodData?: Record<string, unknown>;
    },
  ) {
    if (isDirectOrderPayment(order))
      throw new Error('Direct orders must use verified direct settlement');
    if (order.status === 'completed') {
      return;
    }

    let completedOrder: PaymentOrder | undefined;
    const completedAt = new Date();

    await db.transaction(async (tx) => {
      const { lockDirectAuthor, applyWalletEntry } =
        await import('@/lib/direct-payments/entitlements');
      await lockDirectAuthor(tx, order.authorId);
      await referralLock(tx, `customer:${order.authorId}`);
      const [updatedOrder] = await tx
        .update(paymentOrders)
        .set({
          status: 'completed',
          completedAt,
          updatedAt: new Date(),
        })
        .where(unsettledLegacyOrder(order.orderId))
        .returning();

      if (!updatedOrder) {
        return;
      }

      completedOrder = updatedOrder;
      await tx
        .insert(referralOutbox)
        .values([
          {
            kind: 'payment-credit-notification',
            dedupeKey: `payment-email:${updatedOrder.orderId}`,
            payload: { orderId: updatedOrder.orderId },
          },
          {
            kind: 'payment-fiscal-document',
            dedupeKey: `payment-fiscal:${updatedOrder.orderId}`,
            payload: { orderId: updatedOrder.orderId },
          },
        ])
        .onConflictDoNothing();
      const finalStripeAmount = (updatedOrder.metadata as StripeCheckoutMetadata | null)?.stripe
        ?.amountTotal;
      if (growthMeasurementEnabled()) {
        await tx
          .transaction((analyticsTx) =>
            snapshotShareFirstPayment(analyticsTx, updatedOrder.orderId),
          )
          .catch(() => console.warn('Could not save share attribution for first payment'));
      }
      await accrueOrderCommission(
        tx,
        updatedOrder.orderId,
        completedAt,
        typeof finalStripeAmount === 'number' ? finalStripeAmount : null,
        updatedOrder.currency,
      );

      // Old sessions can still settle while new checkout is paused.
      const { credits } = updatedOrder.creditBundle as { credits: number };
      const walletCents = credits * 100;
      if (!Number.isSafeInteger(walletCents) || walletCents <= 0) {
        throw new Error('Legacy payment bundle requires reconciliation');
      }
      const [legacyGrant] = await tx
        .select({ id: creditLedger.id })
        .from(creditLedger)
        .where(
          and(
            eq(creditLedger.purchaseId, updatedOrder.orderId),
            eq(creditLedger.creditEventType, 'creditPurchase'),
          ),
        )
        .limit(1);
      if (legacyGrant) throw new Error('Legacy payment already credited. Reconciliation required.');
      await applyWalletEntry(tx, {
        authorId: updatedOrder.authorId,
        amountCents: walletCents,
        kind: 'grant',
        idempotencyKey: 'legacy-payment:' + updatedOrder.orderId,
      });
      await tx.insert(paymentEvents).values({
        orderId: updatedOrder.orderId,
        eventType: 'payment_completed',
        data: { provider: options.source, walletCents },
      });
      const metadata = updatedOrder.metadata as StripeCheckoutMetadata | null;
      const analytics = metadata?.analytics;
      const eligiblePurchase = buildPurchaseAnalyticsOutboxEntry(updatedOrder);
      if (eligiblePurchase) {
        const [completedCount] = await tx
          .select({ value: count() })
          .from(paymentOrders)
          .where(
            and(
              eq(paymentOrders.authorId, updatedOrder.authorId),
              eq(paymentOrders.status, 'completed'),
              sql`${paymentOrders.amount} > 0`,
              sql`${paymentOrders.metadata}->'stripe'->>'livemode' IS DISTINCT FROM 'false'`,
            ),
          );
        eligiblePurchase.params = {
          ...eligiblePurchase.params,
          customer_type: Number(completedCount?.value || 0) <= 1 ? 'new' : 'returning',
        };
        await enqueuePaymentAnalytics(tx, eligiblePurchase);
      }

      // Ads delivery checks this exact checkout grant again before sending.
      try {
        const adContext = sanitizeAdContext(metadata?.ads);
        const adConversionInput = buildCreditOrderConversionInput(updatedOrder);
        if (
          analytics?.ad_user_data === 'granted' &&
          analytics.analytics_storage === 'granted' &&
          analytics.consent_version &&
          adContext?.adConsent === 'granted' &&
          adConversionInput.amountCents > 0
        ) {
          await enqueueAdConversion(tx, {
            conversion: conversions.orderCreated(adConversionInput),
            authorId: updatedOrder.authorId,
            adContext,
            occurredAt: completedAt,
          });
        }
      } catch (adError) {
        console.error('[AdConversionOutbox] order_created could not be built', {
          error: adError instanceof Error ? adError.name : 'unknown',
        });
      }
    });

    if (!completedOrder) {
      return;
    }

    try {
      await sendLegacyPaymentNotification(completedOrder);
    } catch (error) {
      console.error('Failed to send credits added notification', {
        error: error instanceof Error ? error.name : 'unknown',
      });
    }

    if (options.paymentMethodData?.type === 'card') {
      try {
        await this.savePaymentMethod(completedOrder.authorId, options.paymentMethodData);
      } catch (error) {
        console.error('Error saving payment method', {
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
    }

    try {
      const { fiscalDocumentService } = await import('./fiscal-documents');
      await fiscalDocumentService.issueForCompletedStripeOrder(completedOrder);
    } catch (error) {
      console.error('Failed to issue KeyInvoice fiscal document', {
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  },

  async savePaymentMethod(
    userId: string,
    paymentMethodData: Record<string, unknown>,
    provider: PaymentSource = 'stripe',
  ) {
    const last4 = (paymentMethodData.last4 as string) || '';
    const providerRef =
      (paymentMethodData.providerRef as string | undefined) || `${provider}-${last4}`;

    const existingMethods = await db
      .select()
      .from(paymentMethods)
      .where(
        and(
          eq(paymentMethods.authorId, userId),
          eq(paymentMethods.provider, provider),
          eq(paymentMethods.providerRef, providerRef),
        ),
      );

    if (existingMethods.length > 0) {
      return;
    }

    await db.insert(paymentMethods).values({
      authorId: userId,
      provider,
      providerRef,
      brand: (paymentMethodData.brand as string) || null,
      last4: last4 || null,
      expMonth: paymentMethodData.exp_month
        ? parseInt(paymentMethodData.exp_month as string)
        : null,
      expYear: paymentMethodData.exp_year ? parseInt(paymentMethodData.exp_year as string) : null,
      billingDetails:
        (paymentMethodData.billing_details as Record<string, unknown> | undefined) || null,
      isDefault: false,
    });
  },

  async getUserPaymentHistory(userId: string, limit: number = 20) {
    const orders = await db
      .select({
        id: paymentOrders.orderId,
        providerOrderId: paymentOrders.providerOrderId,
        providerPublicId: paymentOrders.providerPublicId,
        creditBundle: paymentOrders.creditBundle,
        amount: paymentOrders.amount,
        currency: paymentOrders.currency,
        status: paymentOrders.status,
        provider: paymentOrders.provider,
        metadata: paymentOrders.metadata,
        createdAt: paymentOrders.createdAt,
        updatedAt: paymentOrders.updatedAt,
        fiscalDocumentId: fiscalDocuments.id,
        fiscalDocumentStatus: fiscalDocuments.status,
        fiscalDocumentFullNumber: fiscalDocuments.fullDocNumber,
        fiscalDocumentDocType: fiscalDocuments.docType,
        fiscalDocumentIssuedAt: fiscalDocuments.issuedAt,
        fiscalDocumentPdfStoragePath: fiscalDocuments.pdfStoragePath,
        fiscalDocumentLastError: fiscalDocuments.lastError,
      })
      .from(paymentOrders)
      .leftJoin(fiscalDocuments, eq(fiscalDocuments.orderId, paymentOrders.orderId))
      .where(eq(paymentOrders.authorId, userId))
      .orderBy(desc(paymentOrders.createdAt))
      .limit(limit);

    return orders.map((order) => {
      const metadata = order.metadata as StripeCheckoutMetadata | null;
      const stripe = metadata?.stripe;

      return {
        ...order,
        revolutOrderId: order.provider === 'revolut' ? order.providerOrderId : null,
        stripeInvoiceId: stripe?.invoiceId || null,
        stripeInvoiceHostedUrl: stripe?.invoiceHostedUrl || null,
        stripeInvoicePdf: stripe?.invoicePdf || null,
        paymentMethodType: stripe?.paymentMethodType || null,
        fiscalDocument: order.fiscalDocumentId
          ? {
              id: order.fiscalDocumentId,
              status: order.fiscalDocumentStatus,
              fullDocNumber: order.fiscalDocumentFullNumber,
              docType: order.fiscalDocumentDocType,
              issuedAt: order.fiscalDocumentIssuedAt,
              pdfUrl:
                canDownloadFiscalPdf(order.fiscalDocumentStatus) &&
                order.fiscalDocumentPdfStoragePath
                  ? `/api/payments/fiscal-documents/${order.fiscalDocumentId}/pdf`
                  : null,
              lastError: order.fiscalDocumentLastError,
            }
          : null,
      };
    });
  },
};
