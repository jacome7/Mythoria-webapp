/** @jest-environment node */
const mockTransaction = jest.fn();
const mockEnqueueAdConversion = jest.fn();
const mockApplyWalletEntry = jest.fn();
const mockStripe = {
  checkout: { sessions: { create: jest.fn(), retrieve: jest.fn() } },
};

/** Chainable Drizzle stand-in: builder calls return itself; awaiting yields `result`. */
function mockChain(result: unknown, onValues?: (values: unknown) => void): unknown {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') {
          return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject);
        }
        if (prop === 'values' && onValues) {
          return (values: unknown) => {
            onValues(values);
            return proxy;
          };
        }
        return () => proxy;
      },
    },
  );
  return proxy;
}

jest.mock('../index', () => ({
  db: {
    transaction: (...args: unknown[]) => mockTransaction(...args),
    select: () => mockChain([]),
    update: () => mockChain([]),
    insert: () => mockChain([]),
  },
}));
jest.mock('./referrals', () => ({
  referralLock: jest.fn(),
  accrueOrderCommission: jest.fn(),
  captureOrderReferral: jest.fn(),
  adjustProviderCommission: jest.fn(),
}));
jest.mock('./fiscal-documents', () => ({
  fiscalDocumentService: { issueForCompletedStripeOrder: jest.fn() },
}));
jest.mock('../../lib/notifications/client', () => ({
  notificationClient: { sendCreditsAddedNotification: jest.fn() },
}));
jest.mock('@/lib/openai-ads/outbox', () => ({
  enqueueAdConversion: (...args: unknown[]) => mockEnqueueAdConversion(...args),
}));
jest.mock('@/lib/direct-payments/entitlements', () => ({
  lockDirectAuthor: jest.fn(),
  applyWalletEntry: (...args: unknown[]) => mockApplyWalletEntry(...args),
}));
jest.mock('stripe', () => ({ __esModule: true, default: jest.fn(() => mockStripe) }));

import {
  analyticsOutbox,
  authorCreditBalances,
  creditLedger,
  paymentEvents,
  paymentOrders,
} from '../schema';
import {
  buildCheckoutAnalyticsOutboxEntry,
  buildCreditOrderConversionInput,
  buildDirectPurchaseAdInput,
  buildPurchaseAnalyticsOutboxEntry,
  paymentService,
} from './payment';
import type { PaymentOrder } from '../schema';

const adContext = {
  adConsent: 'granted' as const,
  oppref: 'opp-1',
  obref: 'ob-1',
  ipAddress: '203.0.113.7',
  userAgent: 'Mozilla/5.0',
  sourceUrl: 'https://mythoria.pt/en-US/buy-credits',
  capturedAt: '2026-11-16T10:00:00.000Z',
};
const placedAt = new Date('2026-11-16T10:00:00.000Z');
const analytics = {
  client_id: '123.456',
  session_id: 123,
  attribution_id: 'receipt-1',
  analytics_storage: 'granted' as const,
  ad_user_data: 'granted' as const,
  ad_personalization: 'granted' as const,
  engagement_time_msec: 500,
  consent_version: 3,
  consent_granted_at: placedAt.toISOString(),
  captured_at: placedAt.toISOString(),
};

const starterBreakdown = {
  totalCredits: 100,
  totalAmount: 9.99,
  itemsBreakdown: [
    {
      packageId: 1,
      packageKey: 'starter',
      quantity: 1,
      credits: 100,
      unitPrice: 9.99,
      totalPrice: 9.99,
    },
  ],
};

function order(overrides: Record<string, unknown> = {}): PaymentOrder {
  return {
    orderId: 'order-1',
    authorId: 'author-1',
    amount: 999,
    currency: 'eur',
    status: 'pending',
    createdAt: placedAt,
    completedAt: new Date('2026-11-16T10:03:00.000Z'),
    creditBundle: { credits: 100, price: 9.99 },
    metadata: {
      orderTotals: starterBreakdown,
      stripe: { amountTotal: 1049 },
      analytics,
      ads: adContext,
    },
    ...overrides,
  } as unknown as PaymentOrder;
}

describe('buildCreditOrderConversionInput', () => {
  it('uses the final Stripe VAT-inclusive total and the GA4 package id', () => {
    expect(buildCreditOrderConversionInput(order())).toEqual({
      orderId: 'order-1',
      amountCents: 1049,
      currency: 'EUR',
      packageKey: 'credit_package_starter',
      packageName: '100 Mythoria Credits',
      credits: 100,
    });
  });

  it('falls back to the order amount and a legacy package for old metadata', () => {
    expect(buildCreditOrderConversionInput(order({ metadata: null }))).toMatchObject({
      amountCents: 999,
      packageKey: 'credit_package_legacy_100',
      credits: 100,
    });
  });
});

it('measures a live direct Ground capture with the original Ads consent even when GA4 allocation is unavailable', () => {
  const payment = order({
    status: 'completed',
    amount: 2700,
    creditBundle: { directProduct: 'print' },
    metadata: {
      analytics,
      ads: adContext,
      direct: { delivery: 'ground' },
      stripe: {
        livemode: true,
        amountTotal: 2700,
        totalDetails: { amount_tax: 150, amount_shipping: 0 },
      },
    },
  });
  expect(buildPurchaseAnalyticsOutboxEntry(payment)).toBeUndefined();
  expect(buildDirectPurchaseAdInput(payment)?.conversion).toMatchObject({
    data: { amount: 2700, contents: [{ id: 'direct_print', amount: 2700 }] },
  });
  expect(
    buildDirectPurchaseAdInput({
      ...payment,
      metadata: {
        ...(payment.metadata as Record<string, unknown>),
        stripe: { livemode: false, amountTotal: 2700 },
      },
    }),
  ).toBeUndefined();
});

it('does not try legacy package metadata for an unrecognized direct product', () => {
  const payment = order({ creditBundle: { directProduct: 'unknown' } });
  expect(buildCheckoutAnalyticsOutboxEntry(payment, placedAt)).toBeUndefined();
  expect(buildPurchaseAnalyticsOutboxEntry(payment)).toBeUndefined();
});

describe('paymentService.completeOrder OpenAI Ads conversion', () => {
  function completionTx(updated: PaymentOrder | undefined) {
    const tx = {
      update: jest.fn(() => mockChain(updated ? [updated] : [])),
      insert: jest.fn(() => mockChain([])),
      select: jest.fn((fields: Record<string, unknown>) =>
        mockChain(Object.hasOwn(fields, 'value') ? [{ value: 1 }] : []),
      ),
      transaction: jest.fn(),
    };
    tx.transaction.mockImplementation(async (callback) => callback(tx));
    mockTransaction.mockImplementation(async (callback) => callback(tx));
    return tx;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('enqueues order_created in the completion transaction with the stored ad context', async () => {
    const tx = completionTx(order({ status: 'completed' }));

    await paymentService.completeOrder(order(), { source: 'stripe' });

    expect(tx.transaction).toHaveBeenCalledTimes(1);
    expect(tx.insert).toHaveBeenCalledWith(analyticsOutbox);
    expect(mockEnqueueAdConversion).toHaveBeenCalledTimes(1);
    const [executor, input] = mockEnqueueAdConversion.mock.calls[0];
    expect(executor).toBe(tx);
    expect(input).toMatchObject({
      conversion: {
        eventType: 'order_created',
        eventId: 'order_order-1',
        data: {
          type: 'contents',
          amount: 1049,
          currency: 'EUR',
          contents: [{ id: 'credit_package_starter', quantity: 1, amount: 1049 }],
        },
      },
      authorId: 'author-1',
      adContext,
      occurredAt: expect.any(Date),
    });
  });

  it('settles an old Stripe checkout into the euro wallet even when direct checkout is paused', async () => {
    const previous = process.env.DIRECT_PAYMENTS_ENABLED;
    process.env.DIRECT_PAYMENTS_ENABLED = 'false';
    try {
      const tx = completionTx(order({ status: 'completed' }));
      await paymentService.completeOrder(order(), { source: 'stripe' });

      expect(mockApplyWalletEntry).toHaveBeenCalledWith(tx, {
        authorId: 'author-1',
        amountCents: 10000,
        kind: 'grant',
        idempotencyKey: 'legacy-payment:order-1',
      });
      expect(tx.insert).not.toHaveBeenCalledWith(creditLedger);
      expect(tx.insert).not.toHaveBeenCalledWith(authorCreditBalances);
    } finally {
      if (previous === undefined) delete process.env.DIRECT_PAYMENTS_ENABLED;
      else process.env.DIRECT_PAYMENTS_ENABLED = previous;
    }
  });

  it('does not enqueue advertising without the original receipt and ad consent', async () => {
    completionTx(order({ status: 'completed', metadata: { stripe: { amountTotal: 500 } } }));

    await paymentService.completeOrder(order(), { source: 'stripe' });

    expect(mockEnqueueAdConversion).not.toHaveBeenCalled();
  });

  it('still completes the order when the stored metadata cannot be turned into a conversion', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    completionTx(
      order({
        status: 'completed',
        metadata: { orderTotals: { itemsBreakdown: 'not-an-array' } },
      } as unknown as Partial<PaymentOrder>),
    );

    await expect(
      paymentService.completeOrder(order(), { source: 'stripe' }),
    ).resolves.not.toThrow();
    expect(mockEnqueueAdConversion).not.toHaveBeenCalled();
  });

  it('skips zero-amount orders and orders completed elsewhere', async () => {
    completionTx(
      order({ status: 'completed', amount: 0, metadata: { stripe: { amountTotal: 0 } } }),
    );
    await paymentService.completeOrder(order(), { source: 'stripe' });
    completionTx(undefined);
    await paymentService.completeOrder(order(), { source: 'stripe' });
    await paymentService.completeOrder(order({ status: 'completed' }), { source: 'stripe' });

    expect(mockEnqueueAdConversion).not.toHaveBeenCalled();
  });
});

describe('paymentService.createStripeCheckoutSession ad context', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.STRIPE_SECRET_KEY = 'sk_test_mock';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.STRIPE_SECRET_KEY;
  });

  it('stores checkout evidence at reservation and enqueues once when a Stripe session is attached', async () => {
    const inserted: unknown[] = [];
    const checkoutFacts: unknown[] = [];
    const measured: unknown[] = [];
    const created = { ...order(), createdAt: new Date(), providerOrderId: null };
    const attached = { ...created, providerOrderId: 'cs_1' };
    const tx = {
      select: jest
        .fn()
        .mockReturnValueOnce(mockChain([]))
        .mockReturnValueOnce(mockChain([created]))
        .mockReturnValueOnce(mockChain([attached])),
      update: jest.fn(() => mockChain([attached])),
      insert: jest.fn((table: unknown) =>
        mockChain(table === paymentOrders ? [created] : [], (values) => {
          if (table === paymentOrders) inserted.push(values);
          if (table === paymentEvents) checkoutFacts.push(values);
          if (table === analyticsOutbox) measured.push(values);
        }),
      ),
      transaction: jest.fn(),
    };
    tx.transaction.mockImplementation(async (callback) => callback(tx));
    mockTransaction.mockImplementation(async (callback) => callback(tx));
    jest.spyOn(paymentService, 'calculateOrderTotal').mockResolvedValue(starterBreakdown);
    jest.spyOn(paymentService, 'findOrCreateStripeCustomer').mockResolvedValue('cus_1');
    mockStripe.checkout.sessions.create.mockResolvedValue({
      id: 'cs_1',
      url: 'https://checkout.stripe.test/cs_1',
      payment_status: 'unpaid',
    });
    mockStripe.checkout.sessions.retrieve.mockResolvedValue({ id: 'cs_1' });

    const input = {
      userId: 'author-1',
      email: 'a@example.com',
      displayName: 'A',
      creditPackages: [{ packageId: 1, quantity: 1 }],
      successUrl: 'https://mythoria.pt/ok',
      cancelUrl: 'https://mythoria.pt/cancel',
      analyticsSnapshot: analytics,
      adContext,
      idempotencyKey: 'checkout-id',
    };
    await paymentService.createStripeCheckoutSession(input);
    const expectedHash = (inserted[0] as { checkoutRequestHash: string }).checkoutRequestHash;
    attached.checkoutRequestHash = expectedHash;
    await paymentService.createStripeCheckoutSession({ ...input, analyticsSnapshot: undefined });

    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ metadata: { analytics, ads: adContext } });
    expect(
      checkoutFacts.filter(
        (event) => (event as { eventType: string }).eventType === 'payment_initiated',
      ),
    ).toHaveLength(1);
    expect(measured).toEqual([
      expect.objectContaining({ dedupeKey: 'begin_checkout:order-1', sessionId: 123 }),
    ]);
    expect(mockEnqueueAdConversion).toHaveBeenCalledTimes(1);
  });
});
