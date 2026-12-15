import {
  buildStripeCheckoutLineItems,
  buildCheckoutAnalyticsOutboxEntry,
  buildPaymentOrderPurchasePayload,
  buildPurchaseAnalyticsOutboxEntry,
  settledStripeRefundEvidence,
  mapToStripeCheckoutLocale,
  paymentService,
  type CreditPackage,
} from './payment';
import { webcrypto } from 'crypto';
import type { PaymentOrder } from '../schema';
import type Stripe from 'stripe';

const placedAt = new Date('2026-12-15T10:01:00Z');
const capturedAt = new Date('2026-12-15T10:02:00Z');
const auditOrder = {
  orderId: '00000000-0000-4000-8000-000000000001',
  authorId: 'author-1',
  createdAt: placedAt,
  completedAt: capturedAt,
  amount: 250,
  currency: 'EUR',
  creditBundle: { directProduct: 'image_edits', directWalletCents: 150 },
  metadata: {
    stripe: { amountTotal: 250, totalDetails: { amount_tax: 0, amount_shipping: 0 } },
    analytics: {
      analytics_storage: 'granted',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      attribution_id: 'receipt-device-1',
      client_id: '123.456',
      session_id: 123,
      engagement_time_msec: 500,
      consent_version: 3,
      consent_granted_at: '2026-12-15T10:00:00Z',
      captured_at: placedAt.toISOString(),
      first_campaign: { campaign_source: 'google', campaign_medium: 'cpc' },
      latest_campaign: { campaign_source: 'chatgpt', campaign_medium: 'paid' },
    },
  },
};

function auditPayment(overrides: Partial<PaymentOrder> = {}): PaymentOrder {
  return { ...auditOrder, ...overrides } as unknown as PaymentOrder;
}

describe('paymentService.calculateOrderTotal', () => {
  it('calculates totals for valid packages', async () => {
    const getPkgSpy = jest
      .spyOn(paymentService, 'getCreditPackage')
      .mockImplementation(async (id) => {
        if (id === 1) {
          return { id: 1, credits: 100, price: 10 } as CreditPackage;
        }
        if (id === 2) {
          return { id: 2, credits: 200, price: 18 } as CreditPackage;
        }
        return undefined;
      });

    const result = await paymentService.calculateOrderTotal([
      { packageId: 1, quantity: 2 },
      { packageId: 2, quantity: 1 },
    ]);

    expect(result.totalCredits).toBe(400);
    expect(result.totalAmount).toBe(38);
    expect(result.itemsBreakdown).toHaveLength(2);
    getPkgSpy.mockRestore();
  });

  it('throws for invalid package id', async () => {
    jest.spyOn(paymentService, 'getCreditPackage').mockResolvedValue(undefined);
    await expect(
      paymentService.calculateOrderTotal([{ packageId: 99, quantity: 1 }]),
    ).rejects.toThrow('Invalid package ID: 99');
  });
});

describe('paymentService.constructStripeWebhookEvent', () => {
  const webhookSecret = 'whsec_test_secret';

  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_mock';
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
    const globalWithFetch = globalThis as typeof globalThis & { fetch?: typeof fetch };
    globalWithFetch.fetch = globalWithFetch.fetch || jest.fn();
    Object.defineProperty(globalThis, 'crypto', {
      value: webcrypto,
      configurable: true,
    });
  });

  it('constructs a Stripe event for a valid signature', async () => {
    const payload = JSON.stringify({
      id: 'evt_test',
      object: 'event',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_123',
          object: 'checkout.session',
        },
      },
    });
    const crypto = await import('crypto');
    const timestamp = Math.floor(Date.now() / 1000);
    const signatureHash = crypto
      .createHmac('sha256', webhookSecret)
      .update(`${timestamp}.${payload}`)
      .digest('hex');
    const signature = `t=${timestamp},v1=${signatureHash}`;

    const event = await paymentService.constructStripeWebhookEvent(payload, signature);

    expect(event.id).toBe('evt_test');
    expect(event.type).toBe('checkout.session.completed');
  });

  it('throws for an invalid Stripe signature', async () => {
    const payload = JSON.stringify({ id: 'evt_test', object: 'event' });

    await expect(paymentService.constructStripeWebhookEvent(payload, 'invalid')).rejects.toThrow();
  });
});

describe('buildStripeCheckoutLineItems', () => {
  const previousTaxCode = process.env.STRIPE_CREDIT_TAX_CODE;

  afterEach(() => {
    if (previousTaxCode === undefined) {
      delete process.env.STRIPE_CREDIT_TAX_CODE;
    } else {
      process.env.STRIPE_CREDIT_TAX_CODE = previousTaxCode;
    }
  });

  it('creates tax-inclusive EUR line items for credit packages', () => {
    delete process.env.STRIPE_CREDIT_TAX_CODE;

    const [lineItem] = buildStripeCheckoutLineItems([
      {
        packageId: 1,
        quantity: 2,
        credits: 100,
        unitPrice: 9.99,
        totalPrice: 19.98,
      },
    ]);

    expect(lineItem).toMatchObject({
      quantity: 2,
      price_data: {
        currency: 'eur',
        unit_amount: 999,
        tax_behavior: 'inclusive',
        product_data: {
          name: '100 Mythoria Credits',
          metadata: {
            mythoriaPackageId: '1',
          },
        },
      },
    });
  });

  it('adds the configured Stripe Tax code when present', () => {
    process.env.STRIPE_CREDIT_TAX_CODE = 'txcd_test';

    const [lineItem] = buildStripeCheckoutLineItems([
      {
        packageId: 2,
        quantity: 1,
        credits: 250,
        unitPrice: 20,
        totalPrice: 20,
      },
    ]);

    expect(lineItem?.price_data?.product_data).toMatchObject({
      tax_code: 'txcd_test',
    });
  });
});

describe('mapToStripeCheckoutLocale', () => {
  it.each([
    ['en-US', 'en'],
    ['pt-PT', 'pt'],
    ['es-ES', 'es'],
    ['fr-FR', 'fr'],
    ['de-DE', 'de'],
  ])('maps Mythoria locale %s to Stripe locale %s', (mythoriaLocale, stripeLocale) => {
    expect(mapToStripeCheckoutLocale(mythoriaLocale)).toBe(stripeLocale);
  });

  it('falls back to auto for unsupported locale input', () => {
    expect(mapToStripeCheckoutLocale('it-IT')).toBe('auto');
    expect(mapToStripeCheckoutLocale()).toBe('auto');
  });
});

function invoice(
  order: PaymentOrder,
  grossTotal: string,
  netTotal: string,
  taxTotal: string | null,
) {
  return {
    provider: 'keyinvoice' as const,
    orderId: order.orderId,
    authorId: order.authorId,
    issuedAt: capturedAt,
    status: 'issued' as const,
    docNum: '42',
    grossTotal,
    netTotal,
    taxTotal,
  };
}
describe('buildPaymentOrderPurchasePayload', () => {
  const credits = auditPayment({ creditBundle: { credits: 10, price: 2.5 } });
  it('freezes only the original context until a credit invoice is available', () => {
    const row = buildPurchaseAnalyticsOutboxEntry(credits);
    expect(row?.params).toMatchObject({ transaction_id: credits.orderId, awaiting_invoice: true });
    expect(row?.params).not.toHaveProperty('value');
    expect(buildPaymentOrderPurchasePayload(credits)).toBeUndefined();
  });
  it('rejects unknown, mismatched and voided invoice allocations', () => {
    const issued = invoice(credits, '2.50', '2.36', '0.14');
    for (const override of [
      { taxTotal: null },
      { netTotal: '2.37' },
      { grossTotal: '2.40', netTotal: '2.26' },
      { status: 'voided' as const },
      { authorId: 'wrong' },
      { orderId: 'wrong' },
      { issuedAt: null },
      { docNum: null },
    ]) {
      expect(
        buildPaymentOrderPurchasePayload(credits, undefined, { ...issued, ...override }),
      ).toBeUndefined();
    }
    expect(buildPaymentOrderPurchasePayload(credits, undefined, issued)).toMatchObject({
      value: 2.36,
      tax: 0.14,
    });
  });

  it('respects a confirmed zero tax on direct Stripe payments', () => {
    expect(buildPaymentOrderPurchasePayload(auditPayment())).toMatchObject({
      transaction_id: auditOrder.orderId,
      tax: 0,
      value: 2.5,
      items: [{ item_id: 'direct_image_edits', quantity: 1, price: 2.5 }],
    });
  });

  it('uses only external cents for split direct purchases and the recorded tax and shipping', () => {
    const order = auditPayment({
      metadata: {
        ...auditOrder.metadata,
        stripe: { amountTotal: 250, totalDetails: { amount_tax: 46, amount_shipping: 9 } },
      },
    });
    expect(buildPaymentOrderPurchasePayload(order)).toMatchObject({
      value: 1.95,
      tax: 0.46,
      shipping: 0.09,
    });
  });

  it('leaves monetary measurement unavailable when Stripe tax is missing', () => {
    const order = auditPayment({
      metadata: {
        ...auditOrder.metadata,
        stripe: { amountTotal: 250, totalDetails: { amount_tax: null, amount_shipping: 0 } },
      },
    });
    expect(buildPaymentOrderPurchasePayload(order)).toBeUndefined();
  });

  it('does not report bundled Ground shipping as net item revenue', () => {
    const order = auditPayment({
      creditBundle: { directProduct: 'print' },
      metadata: { ...auditOrder.metadata, direct: { delivery: 'ground' } },
    });
    expect(buildPaymentOrderPurchasePayload(order)).toBeUndefined();
    expect(buildCheckoutAnalyticsOutboxEntry(order, placedAt)?.params).toMatchObject({
      items: [{ item_id: 'direct_print' }],
    });
  });

  it('reconciles stored package lines with the issued invoice after discounts', () => {
    const order = {
      orderId: 'order-123',
      amount: 3800,
      currency: 'EUR',
      creditBundle: { credits: 400, price: 38 },
      metadata: {
        orderTotals: {
          totalCredits: 400,
          totalAmount: 38,
          itemsBreakdown: [
            {
              packageId: 1,
              packageKey: 'starter',
              quantity: 2,
              credits: 100,
              unitPrice: 10,
              totalPrice: 20,
            },
            {
              packageId: 2,
              packageKey: 'creator',
              quantity: 1,
              credits: 200,
              unitPrice: 18,
              totalPrice: 18,
            },
          ],
        },
        stripe: {
          amountTotal: 3700,
          paymentMethodType: 'card',
          totalDetails: { amount_tax: 0, amount_discount: 100, amount_shipping: 0 },
        },
      },
    } as unknown as Parameters<typeof buildPaymentOrderPurchasePayload>[0];

    expect(buildPaymentOrderPurchasePayload(order)).toBeUndefined();
    const webhookPayload = buildPaymentOrderPurchasePayload(
      order,
      undefined,
      invoice(order, '37.00', '34.91', '2.09'),
    );
    expect(webhookPayload).toMatchObject({
      transaction_id: 'order-123',
      value: 34.91,
      tax: 2.09,
      payment_method: 'card',
    });
    expect(webhookPayload).not.toHaveProperty('gross_value');
    expect(webhookPayload?.items).toHaveLength(2);
    // Net prices already account for the discount. There is no verified per-line discount.
    for (const item of webhookPayload!.items) expect(item).not.toHaveProperty('discount');
  });

  it('provides a stable legacy item when captured Stripe totals exist without an item breakdown', () => {
    const order = {
      orderId: 'legacy-order',
      amount: 999,
      currency: 'eur',
      creditBundle: { credits: 100, price: 9.99 },
      metadata: {
        stripe: { amountTotal: 999, totalDetails: { amount_tax: 0, amount_shipping: 0 } },
      },
    } as unknown as Parameters<typeof buildPaymentOrderPurchasePayload>[0];

    expect(
      buildPaymentOrderPurchasePayload(order, undefined, invoice(order, '9.99', '9.99', '0.00')),
    ).toMatchObject({
      transaction_id: 'legacy-order',
      value: 9.99,
      tax: 0,
      items: [{ item_id: 'credit_package_legacy_100', quantity: 1, price: 9.99 }],
    });
    expect(buildPaymentOrderPurchasePayload(order)).toBeUndefined();
  });
});

describe('checkout and purchase analytics', () => {
  it('uses the original receipt and campaign across checkout and capture', () => {
    const order = auditPayment();
    const checkout = buildCheckoutAnalyticsOutboxEntry(order, placedAt);
    expect(checkout).toMatchObject({
      dedupeKey: `begin_checkout:${order.orderId}`,
      attributionId: 'receipt-device-1',
      clientId: '123.456',
      sessionId: 123,
      engagementTimeMsec: 500,
      occurredAt: placedAt,
      params: {
        currency: 'EUR',
        campaign_source: 'chatgpt',
        items: [{ item_id: 'direct_image_edits', quantity: 1 }],
      },
    });
    expect(checkout?.params).not.toHaveProperty('value');
    expect(buildPurchaseAnalyticsOutboxEntry(order, 'new')).toMatchObject({
      dedupeKey: `purchase:${order.orderId}`,
      attributionId: 'receipt-device-1',
      sessionId: 123,
      occurredAt: capturedAt,
      params: { transaction_id: order.orderId, value: 2.5, campaign_source: 'chatgpt' },
    });
  });

  it('does not create purchase or checkout rows without the original GA session', () => {
    const order = auditPayment({
      metadata: {
        ...auditOrder.metadata,
        analytics: { ...auditOrder.metadata.analytics, session_id: undefined },
      },
    });
    expect(buildCheckoutAnalyticsOutboxEntry(order, placedAt)).toBeUndefined();
    expect(buildPurchaseAnalyticsOutboxEntry(order)).toBeUndefined();
  });
});

describe('settled Stripe refund evidence', () => {
  const charge = {
    id: 'ch_1',
    amount: 250,
    amount_refunded: 200,
    currency: 'eur',
    payment_intent: 'pi_1',
  } as Stripe.Charge;
  const refund = (id: string, amount: number, status = 'succeeded') =>
    ({
      id,
      amount,
      currency: 'eur',
      status,
      charge: 'ch_1',
      payment_intent: 'pi_1',
      created: 1797329625,
    }) as Stripe.Refund;

  it('uses individual settled refund identities amid repeated partials on one charge', () => {
    const order = auditPayment();
    const first = settledStripeRefundEvidence(order, charge, refund('re_1', 75));
    const second = settledStripeRefundEvidence(order, charge, refund('re_2', 125));
    expect(first?.data).toMatchObject({ refundId: 're_1', amountCents: 75, netCents: 75 });
    expect(first?.analytics).toMatchObject({
      dedupeKey: 'refund:re_1',
      attributionId: 'receipt-device-1',
      sessionId: 123,
      params: { transaction_id: order.orderId, value: 0.75 },
    });
    expect(first?.analytics?.params).not.toHaveProperty('items');
    expect(second?.analytics).toMatchObject({
      dedupeKey: 'refund:re_2',
      params: { transaction_id: order.orderId, value: 1.25 },
    });
    expect(settledStripeRefundEvidence(order, charge, refund('re_1', 75))).toEqual(first);
    expect(
      settledStripeRefundEvidence(order, charge, refund('re_3', 50, 'pending')),
    ).toBeUndefined();
  });

  it('uses the original components for a full refund and retains gross only for a taxed partial', () => {
    const order = auditPayment({
      metadata: {
        ...auditOrder.metadata,
        stripe: { amountTotal: 250, totalDetails: { amount_tax: 46, amount_shipping: 9 } },
      },
    });
    const partial = settledStripeRefundEvidence(order, charge, refund('re_3', 75));
    expect(partial?.data).toMatchObject({ amountCents: 75 });
    expect(partial?.data).not.toHaveProperty('netCents');
    expect(partial?.analytics).toBeUndefined();
    expect(
      settledStripeRefundEvidence(order, { ...charge, amount_refunded: 250 }, refund('re_4', 250)),
    ).toMatchObject({
      data: { amountCents: 250, netCents: 195, taxCents: 46, shippingCents: 9 },
      analytics: {
        params: {
          value: 1.95,
          tax: 0.46,
          shipping: 0.09,
          items: [{ item_id: 'direct_image_edits' }],
        },
      },
    });
  });
});
