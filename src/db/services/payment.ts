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
import { and, count, desc, eq, ne, sql } from 'drizzle-orm';

import { db } from '../index';
import {
  authors,
  fiscalDocuments,
  paymentEvents,
  paymentMethods,
  paymentOrders,
  analyticsOutbox,
  authorCreditBalances,
  creditLedger,
  type AnalyticsConsent,
  type NewAnalyticsOutboxEntry,
  type PaymentOrder,
} from '../schema';
import {
  buildCheckoutPayload,
  buildPurchasePayload,
  type CreditOrderTotals,
  type GA4CheckoutPayload,
  type GA4PurchasePayload,
  type StoredAnalyticsContext,
} from '../../lib/analytics/ecommerce';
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
  analyticsContext?: StoredAnalyticsContext;
  analyticsConsent?: AnalyticsConsent;
  attributionId?: string;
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
    totalDetails?: {
      amount_tax?: number | null;
      amount_discount?: number | null;
      amount_shipping?: number | null;
    } | null;
    customerDetails?: unknown;
  };
  orderTotals?: CalculatedOrderTotals;
  creditPackages?: CreateOrderRequest['creditPackages'];
  analytics?: {
    client_id?: string;
    session_id?: number | string;
    user_id?: string;
    analytics_storage?: 'granted' | 'denied';
    ad_user_data?: 'granted' | 'denied';
    ad_personalization?: 'granted' | 'denied';
    primary_intent?: string;
    attribution_id?: string;
    page_location?: string;
    page_referrer?: string;
    engagement_time_msec?: number;
  };
  ads?: AdContext;
  [key: string]: unknown;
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

/** Build the authoritative GA4 purchase from the stored order and Stripe's final totals. */
export function buildPaymentOrderPurchasePayload(
  order: PaymentOrder,
  customerType?: 'new' | 'returning',
): GA4PurchasePayload {
  const metadata = order.metadata as StripeCheckoutMetadata | null;
  const creditBundle = order.creditBundle as { credits: number; price: number };
  const grossAmountCents = metadata?.stripe?.amountTotal ?? order.amount;
  const direct = (order.creditBundle as { directProduct?: string })?.directProduct;
  if (direct) {
    const tax =
      metadata?.stripe?.totalDetails?.amount_tax ?? Math.round((grossAmountCents * 6) / 106);
    const value = (grossAmountCents - tax) / 100;
    return {
      transaction_id: order.orderId,
      currency: 'EUR',
      value,
      tax: tax / 100,
      credits_purchased: 0,
      customer_type: customerType,
      items: [
        {
          item_id: 'direct_' + direct,
          item_name: direct,
          item_brand: 'Mythoria',
          item_category: 'Services',
          price: value,
          quantity: 1,
        },
      ],
    };
  }
  const orderTotals: CalculatedOrderTotals = metadata?.orderTotals?.itemsBreakdown?.length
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
    currency: order.currency || 'EUR',
    grossAmountCents,
    taxAmountCents: metadata?.stripe?.totalDetails?.amount_tax ?? 0,
    shippingAmountCents: metadata?.stripe?.totalDetails?.amount_shipping ?? 0,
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

export function buildPurchaseAnalyticsOutboxEntry(
  order: PaymentOrder,
  customerType: 'new' | 'returning',
): NewAnalyticsOutboxEntry | undefined {
  const metadata = order.metadata as StripeCheckoutMetadata | null;
  const analytics = metadata?.analytics;
  if (analytics?.analytics_storage !== 'granted') return undefined;

  const sessionId = Number(analytics.session_id);
  return {
    dedupeKey: `purchase:${order.orderId}`,
    eventName: 'purchase',
    authorId: order.authorId,
    attributionId: analytics.attribution_id,
    clientId: analytics.client_id,
    userId: analytics.user_id,
    sessionId: Number.isSafeInteger(sessionId) && sessionId > 0 ? sessionId : undefined,
    consent: {
      analyticsStorage: 'granted',
      adUserData: analytics.ad_user_data === 'granted' ? 'granted' : 'denied',
      adPersonalization: analytics.ad_personalization === 'granted' ? 'granted' : 'denied',
    },
    pageLocation: analytics.page_location,
    pageReferrer: analytics.page_referrer,
    engagementTimeMsec: analytics.engagement_time_msec,
    params: {
      ...buildPaymentOrderPurchasePayload(order, customerType),
      ...(analytics.primary_intent ? { primary_intent: analytics.primary_intent } : {}),
    },
  };
}

export function getStripeRefundAmountCents(event: Stripe.Event, charge: Stripe.Charge): number {
  const previous = event.data.previous_attributes as { amount_refunded?: number } | undefined;
  if (typeof previous?.amount_refunded === 'number') {
    return Math.max(0, charge.amount_refunded - previous.amount_refunded);
  }
  const latestRefund = [...(charge.refunds?.data || [])].sort(
    (left, right) => right.created - left.created,
  )[0];
  return latestRefund?.amount ?? charge.amount_refunded;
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
    let totalAmount = 0;
    const itemsBreakdown: CalculatedOrderTotals['itemsBreakdown'] = [];

    for (const item of packages) {
      const pkg = await this.getCreditPackage(item.packageId);
      if (!pkg) {
        throw new Error(`Invalid package ID: ${item.packageId}`);
      }

      const itemTotalPrice = pkg.price * item.quantity;
      const itemTotalCredits = pkg.credits * item.quantity;

      totalCredits += itemTotalCredits;
      totalAmount += itemTotalPrice;

      itemsBreakdown.push({
        packageId: item.packageId,
        packageKey: pkg.key,
        quantity: item.quantity,
        credits: pkg.credits,
        unitPrice: pkg.price,
        totalPrice: itemTotalPrice,
      });
    }

    return {
      totalCredits,
      totalAmount,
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
    const adContext = sanitizeAdContext(checkoutData.adContext);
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
            ...(checkoutData.analyticsContext || checkoutData.analyticsConsent
              ? {
                  analytics: {
                    client_id: checkoutData.analyticsContext?.clientId,
                    session_id: checkoutData.analyticsContext?.sessionId,
                    user_id: checkoutData.analyticsContext?.userId,
                    analytics_storage: (
                      checkoutData.analyticsContext?.consent || checkoutData.analyticsConsent
                    )?.analyticsStorage,
                    ad_user_data: (
                      checkoutData.analyticsContext?.consent || checkoutData.analyticsConsent
                    )?.adUserData,
                    ad_personalization: (
                      checkoutData.analyticsContext?.consent || checkoutData.analyticsConsent
                    )?.adPersonalization,
                    primary_intent: checkoutData.analyticsContext?.primaryIntent,
                    attribution_id: checkoutData.attributionId,
                    page_location: checkoutData.analyticsContext?.pageLocation,
                    page_referrer: checkoutData.analyticsContext?.pageReferrer,
                    engagement_time_msec: checkoutData.analyticsContext?.engagementTimeMsec,
                  },
                }
              : {}),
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

      const metadata = mergeMetadata(order.metadata, {
        stripe: {
          checkoutSessionId: checkoutSession.id,
          checkoutUrl: checkoutSession.url,
          customerId,
          paymentStatus: checkoutSession.payment_status,
        },
      });

      const [updatedOrder] = await db
        .update(paymentOrders)
        .set({
          providerOrderId: checkoutSession.id,
          providerPublicId: checkoutSession.id,
          metadata,
          updatedAt: new Date(),
          expiresAt: checkoutSession.expires_at
            ? new Date(checkoutSession.expires_at * 1000)
            : order.expiresAt,
        })
        .where(eq(paymentOrders.orderId, order.orderId))
        .returning();

      await db.insert(paymentEvents).values({
        orderId: order.orderId,
        eventType: 'payment_initiated',
        data: {
          provider: 'stripe',
          checkoutSessionId: checkoutSession.id,
          paymentStatus: checkoutSession.payment_status,
        },
      });

      const persistedOrder = updatedOrder || order;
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

        case 'charge.refunded':
          await this.recordStripeChargeEvent(
            event.data.object as Stripe.Charge,
            'refund_completed',
            event.id,
            getStripeRefundAmountCents(event, event.data.object as Stripe.Charge),
          );
          await this.reconcileReferralCharge((event.data.object as Stripe.Charge).id, event.id);
          return { success: true, message: 'Stripe charge refund recorded' };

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
      console.error('Stripe webhook processing error:', error);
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
    sessionEvent: Stripe.Checkout.Session,
    stripeEventId?: string,
  ) {
    const session = await retrieveExpandedCheckoutSession(sessionEvent.id);
    const order = await this.getOrderByStripeSessionId(session.id);
    if (!order) {
      throw new Error(`Stripe order not found: ${session.id}`);
    }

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
        .where(eq(paymentOrders.orderId, order.orderId));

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
        console.error('Failed to retrieve Stripe invoice:', error);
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
      .where(eq(paymentOrders.orderId, order.orderId))
      .returning();

    await this.completeOrder(updatedOrder || order, {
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
      .where(eq(paymentOrders.orderId, order.orderId));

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
      .where(eq(paymentOrders.orderId, order.orderId));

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
      const session = await retrieveExpandedCheckoutSession(order.providerOrderId);
      await this.handleStripeCheckoutCompleted(session, stripeEventId);
      return;
    }

    const metadata = mergeMetadata(order.metadata, {
      stripe: {
        paymentIntentId: paymentIntent.id,
        paymentStatus: paymentIntent.status,
        livemode: paymentIntent.livemode,
        amountTotal: paymentIntent.amount_received,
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
      .where(eq(paymentOrders.orderId, order.orderId))
      .returning();

    await this.completeOrder(updatedOrder || order, {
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
      .where(eq(paymentOrders.orderId, order.orderId));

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
    refundAmountCents?: number,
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

      const metadata = order.metadata as StripeCheckoutMetadata | null;
      const analytics = metadata?.analytics;
      if (
        eventType === 'refund_completed' &&
        analytics?.analytics_storage === 'granted' &&
        analytics.client_id
      ) {
        const purchase = buildPaymentOrderPurchasePayload(order);
        const authoritativeRefundAmount = refundAmountCents ?? charge.amount_refunded;
        const fullRefund = authoritativeRefundAmount >= order.amount;
        await tx
          .insert(analyticsOutbox)
          .values({
            dedupeKey: `refund:${stripeEventId || `${charge.id}:${charge.amount_refunded}`}`,
            eventName: 'refund',
            authorId: order.authorId,
            attributionId: analytics.attribution_id,
            clientId: analytics.client_id,
            userId: analytics.user_id,
            sessionId: Number.isSafeInteger(Number(analytics.session_id))
              ? Number(analytics.session_id)
              : undefined,
            consent: {
              analyticsStorage: 'granted',
              adUserData: analytics.ad_user_data === 'granted' ? 'granted' : 'denied',
              adPersonalization: analytics.ad_personalization === 'granted' ? 'granted' : 'denied',
            },
            pageLocation: analytics.page_location,
            pageReferrer: analytics.page_referrer,
            engagementTimeMsec: analytics.engagement_time_msec,
            params: {
              transaction_id: order.orderId,
              currency: order.currency.toUpperCase(),
              value: authoritativeRefundAmount / 100,
              ...(analytics.primary_intent ? { primary_intent: analytics.primary_intent } : {}),
              ...(fullRefund ? { items: purchase.items } : {}),
            },
          })
          .onConflictDoNothing({ target: analyticsOutbox.dedupeKey });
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
      console.error('Failed to record fiscal dispute event:', error);
    }
  },

  async completeOrder(
    order: PaymentOrder,
    options: {
      source: PaymentSource;
      paymentMethodData?: Record<string, unknown>;
    },
  ) {
    if ((order.creditBundle as { directProduct?: string })?.directProduct)
      throw new Error('Direct orders must use verified direct settlement');
    if (order.status === 'completed') {
      console.log(`Order ${order.orderId} already completed, skipping duplicate processing`);
      return;
    }

    let completedOrder: PaymentOrder | undefined;
    const completedAt = new Date();

    await db.transaction(async (tx) => {
      await referralLock(tx, `customer:${order.authorId}`);
      const [updatedOrder] = await tx
        .update(paymentOrders)
        .set({
          status: 'completed',
          completedAt,
          updatedAt: new Date(),
        })
        .where(and(eq(paymentOrders.orderId, order.orderId), ne(paymentOrders.status, 'completed')))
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

      const creditBundle = updatedOrder.creditBundle as { credits: number; price: number };
      if (process.env.DIRECT_PAYMENTS_ENABLED === 'true') {
        // A legacy session opened before cutover can complete after the snapshot.
        const { lockDirectAuthor, applyWalletEntry } =
          await import('@/lib/direct-payments/entitlements');
        await lockDirectAuthor(tx, updatedOrder.authorId);
        await applyWalletEntry(tx, {
          authorId: updatedOrder.authorId,
          amountCents: creditBundle.credits * 100,
          kind: 'grant',
          idempotencyKey: 'legacy-payment:' + updatedOrder.orderId,
        });
        await tx.insert(paymentEvents).values({
          orderId: updatedOrder.orderId,
          eventType: 'payment_completed',
          data: { provider: options.source, walletCents: creditBundle.credits * 100 },
        });
      } else {
        await tx.insert(creditLedger).values({
          authorId: updatedOrder.authorId,
          amount: creditBundle.credits,
          creditEventType: 'creditPurchase',
          purchaseId: updatedOrder.orderId,
          idempotencyKey: `purchase:${updatedOrder.orderId}`,
        });
        await tx
          .insert(authorCreditBalances)
          .values({
            authorId: updatedOrder.authorId,
            totalCredits: creditBundle.credits,
            lastUpdated: new Date(),
          })
          .onConflictDoUpdate({
            target: authorCreditBalances.authorId,
            set: {
              totalCredits: sql`${authorCreditBalances.totalCredits} + ${creditBundle.credits}`,
              lastUpdated: new Date(),
            },
          });

        await tx.insert(paymentEvents).values([
          {
            orderId: updatedOrder.orderId,
            eventType: 'payment_completed',
            data: {
              provider: options.source,
            },
          },
          {
            orderId: updatedOrder.orderId,
            eventType: 'credits_added',
            data: {
              credits: creditBundle.credits,
              provider: options.source,
            },
          },
        ]);
      }
      const metadata = updatedOrder.metadata as StripeCheckoutMetadata | null;
      const analytics = metadata?.analytics;
      if (analytics?.analytics_storage === 'granted') {
        const [completedCount] = await tx
          .select({ value: count() })
          .from(paymentOrders)
          .where(
            and(
              eq(paymentOrders.authorId, updatedOrder.authorId),
              eq(paymentOrders.status, 'completed'),
            ),
          );
        const outboxEntry = buildPurchaseAnalyticsOutboxEntry(
          updatedOrder,
          Number(completedCount?.value || 0) <= 1 ? 'new' : 'returning',
        );
        if (outboxEntry) {
          await tx
            .insert(analyticsOutbox)
            .values(outboxEntry)
            .onConflictDoNothing({ target: analyticsOutbox.dedupeKey });
        }
      }

      // OpenAI Ads `order_created` is sent regardless of analytics consent; identifiers in the
      // stored ad context are only present when advertising consent was granted at checkout.
      // Building the conversion from stored metadata must never roll the payment back.
      try {
        const adConversionInput = buildCreditOrderConversionInput(updatedOrder);
        if (adConversionInput.amountCents > 0) {
          await enqueueAdConversion(tx, {
            conversion: conversions.orderCreated(adConversionInput),
            authorId: updatedOrder.authorId,
            adContext: sanitizeAdContext(metadata?.ads) ?? null,
            occurredAt: completedAt,
          });
        }
      } catch (adError) {
        console.error('[AdConversionOutbox] order_created could not be built', {
          error: adError instanceof Error ? adError.name : 'unknown',
        });
      }

      console.log(
        `Order ${updatedOrder.orderId} completed - ${creditBundle.credits} credits added to user ${updatedOrder.authorId}`,
      );
    });

    if (!completedOrder) {
      console.log(`Order ${order.orderId} was completed by another webhook worker`);
      return;
    }

    try {
      const [author] = await db
        .select()
        .from(authors)
        .where(eq(authors.authorId, completedOrder.authorId));

      if (author && !author.accountClosedAt) {
        const creditBundle = completedOrder.creditBundle as { credits: number; price: number };
        await notificationClient.sendCreditsAddedNotification({
          email: author.email,
          name: author.displayName,
          credits: creditBundle.credits,
          preferredLocale: author.preferredLocale,
          authorId: author.authorId,
          source: options.source,
          entityId: completedOrder.orderId,
        });
      }
    } catch (error) {
      console.error('Failed to send credits added notification:', error);
    }

    if (options.paymentMethodData?.type === 'card') {
      try {
        await this.savePaymentMethod(completedOrder.authorId, options.paymentMethodData);
      } catch (error) {
        console.error('Error saving payment method:', error);
      }
    }

    try {
      const { fiscalDocumentService } = await import('./fiscal-documents');
      await fiscalDocumentService.issueForCompletedStripeOrder(completedOrder);
    } catch (error) {
      console.error('Failed to issue KeyInvoice fiscal document:', error);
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
