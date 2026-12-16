/** @jest-environment node */
import { POST as adminCommand } from '@/app/api/internal/direct-payments/command/route';
import { DELETE as deleteAccount } from '@/app/api/user/delete-account/route';
const mockClerkDelete = jest.fn(),
  mockClerkAuth = jest.fn();
jest.mock('@clerk/nextjs/server', () => ({
  auth: () => mockClerkAuth(),
  clerkClient: async () => ({ users: { deleteUser: mockClerkDelete } }),
}));
jest.mock('@/lib/print/oidc', () => ({ verifyPrintIdentity: async () => undefined }));

import {
  financialEvidence,
  settleAccountClosure,
  closureConsent,
  holdExternalClosure,
} from './closure';
import { reviewLateWorkflowFailures, reviewLegacyFailure } from './review';
import { authorService, promotionCodeService } from '@/db/services';
import {
  productGenerationRequests,
  paymentReviews,
  promotionCodes,
  promotionCodeRedemptions,
} from '@/db/schema';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import type Stripe from 'stripe';
import {
  addresses,
  directPrintCheckouts,
  authors,
  authorCreditBalances,
  analyticsOutbox,
  analyticsAttributions,
  creditLedger,
  directEditJobs,
  directEntitlementLedger,
  directOrderRefunds,
  directOrders,
  directWalletLedger,
  fiscalDocumentEvents,
  fiscalDocuments,
  paymentEvents,
  paymentOrders,
  printFulfillments,
  printProviders,
  printRequests,
  stories,
  storyGenerationRequests,
  referralAssignments,
  referralCodes,
  referralCommissions,
  referralOutbox,
  referralOwners,
  referralSnapshots,
  referralTerms,
} from '@/db/schema';
import { fiscalDocumentService, lineItemsFromOrder } from '@/db/services/fiscal-documents';
import { finishDirectEditJob } from '@/lib/direct-edit-jobs';
import { buildKeyInvoiceDocumentPayload } from '@/lib/keyinvoice/document-builder';
import { cancelPrintBeforeDispatch, requestPrintCancellation } from '@/lib/print/cancellation';
import { reconcilePaidPrints } from '@/lib/print/paid-checkout';
import {
  startPrintCheckout,
  validateDirectPrintSelection,
  recoverPrintCheckout,
} from '@/lib/print/checkout';
import { withPrintTicket } from '@/lib/print/fulfillment';
import { getPurchaserPrintOrder, listPurchaserPrintOrders } from '@/lib/print/purchaser-orders';
import {
  applyEntitlementEntry,
  applyWalletEntry,
  getDirectBalance,
  grantDirectRegistrationAllowances,
  lockDirectAuthor,
  restoreDirectEntitlement,
  spendDirectEntitlement,
} from './entitlements';
import {
  consumeDirectOrder,
  directReconciliationCandidates,
  getOwnedDirectOrder,
  quoteDirectOrder,
  reserveDirectOrder,
  restoreDirectOrder,
  restoreDirectOrderToBalance,
  type DirectOrder,
} from './orders';
import {
  cancelDirectOrder,
  handleDirectStripeEvent,
  refundExternalDirectOrder,
  syncDirectStripeOrder,
} from './stripe';

let mockDatabase: NodePgDatabase;
const mockStripe = {
  checkout: { sessions: { create: jest.fn(), retrieve: jest.fn() } },
  charges: { retrieve: jest.fn() },
  refunds: { create: jest.fn(), retrieve: jest.fn() },
};
jest.mock('@/db', () => ({
  get db() {
    return mockDatabase;
  },
}));
jest.mock('@/db/services/payment', () => ({
  ...jest.requireActual('@/db/services/payment'),
  getStripeClient: () => mockStripe,
}));
jest.mock('@/lib/auth', () => ({ getCurrentAuthor: jest.fn() }));
jest.mock('@/config/environment', () => ({
  getEnvironmentConfig: () => ({
    storyGeneration: { apiKey: 'fixture' },
    notification: { apiKey: 'fixture' },
    admin: { apiUrl: 'https://admin.example.test', apiKey: 'fixture' },
  }),
}));

const target = process.env.DIRECT_PAYMENTS_TEST_DATABASE_URL;
const checkout = {
  email: 'direct-test@example.invalid',
  returnUrl: 'https://app.example.test/en-US/payment-return',
};

(target ? describe : describe.skip)('direct orders in isolated PostgreSQL', () => {
  let pool: Pool;
  const flags = {
    KEYINVOICE_ENABLED: 'true',
    KEYINVOICE_DRAFT_ONLY: 'true',
    KEYINVOICE_TAX_ID_BY_RATE_JSON: '{"6":"3","23":"1"}',
    KEYINVOICE_FALLBACK_TAX_ID: '3',
    KEYINVOICE_PAYMENT_METHOD_ID_STRIPE: '7',
    KEYINVOICE_PRODUCT_IDS_BY_PACKAGE_KEY_JSON: '{"direct_text_edits":"MYT-TXT20"}',
    PRINT_PROOF_BUCKET: 'fixture',
    PRINT_INTERNAL_AUDIENCE: 'https://test.example',
    PRINT_ADMIN_SERVICE_ACCOUNT: 'admin@example.test',
    PRINT_SCHEDULER_SERVICE_ACCOUNT: 'worker@example.test',
    DIRECT_PAYMENTS_ENABLED: 'true',
    DIRECT_STRIPE_TAX_CODES_JSON: JSON.stringify({
      ebook: 'txcd_00000001',
      audiobook: 'txcd_00000002',
      text_edits: 'txcd_00000003',
      print: 'txcd_00000004',
    }),
    REFERRAL_PROGRAM_ENABLED: 'true',
    REFERRAL_COMMISSION_ENABLED: 'true',
    REFERRAL_MODE: 'shadow',
  };
  const previousFlags = Object.fromEntries(
    Object.keys(flags).map((key) => [key, process.env[key]]),
  );

  beforeAll(async () => {
    const url = new URL(target!);
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.pathname !== '/direct_payments_test' ||
      !url.port ||
      url.port === '5432'
    ) {
      throw new Error(
        'Use an isolated loopback direct_payments_test database on a non-default port.',
      );
    }
    pool = new Pool({ connectionString: url.href });
    mockDatabase = drizzle(pool);
    Object.assign(process.env, flags);
    const migratedAuthor = await fixture();
    await pool.query(
      "insert into direct_entitlement_ledger (author_id, action_id, kind, product) values ($1, 'registration', 'grant', 'legacy_migration')",
      [migratedAuthor],
    );
    await expect(
      pool.query('insert into author_credit_balances (author_id, total_credits) values ($1, 0)', [
        migratedAuthor,
      ]),
    ).rejects.toMatchObject({ code: '55000' });
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterAll(async () => {
    for (const [key, value] of Object.entries(previousFlags)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await pool?.end();
  });

  async function fixture(wallet = 0, allowFree = false) {
    const authorId = randomUUID();
    await mockDatabase.insert(authors).values({
      authorId,
      clerkUserId: `test_${authorId}`,
      email: `${authorId}@example.invalid`,
      displayName: 'Test',
    });
    if (allowFree) {
      await Promise.all([
        grantDirectRegistrationAllowances(authorId),
        grantDirectRegistrationAllowances(authorId),
      ]);
    }
    if (wallet) {
      await mockDatabase.transaction(async (tx) => {
        await lockDirectAuthor(tx, authorId);
        await applyWalletEntry(tx, {
          authorId,
          amountCents: wallet,
          kind: 'grant',
          idempotencyKey: 'fixture',
        });
      });
    }
    return authorId;
  }

  it('redeems a fractional code once under concurrent attempts and honors old whole euro codes', async () => {
    const authorId = await fixture(500);
    const code = randomUUID().toUpperCase();
    await mockDatabase.insert(promotionCodes).values([
      { code, amountCents: 250 },
      { code: 'OLD' + code, creditAmount: 2 },
    ]);
    const results = await Promise.all([
      promotionCodeService.redeem(authorId, code),
      promotionCodeService.redeem(authorId, code.toLowerCase()),
    ]);
    expect(results).toContainEqual(
      expect.objectContaining({ ok: true, amountCents: 250, balanceCents: 750 }),
    );
    expect(results).toContainEqual({ ok: false, error: 'invalid_code' });
    expect(
      await mockDatabase
        .select()
        .from(promotionCodeRedemptions)
        .where(eq(promotionCodeRedemptions.authorId, authorId)),
    ).toMatchObject([{ grantedCents: 250, creditsGranted: null }]);
    expect(await promotionCodeService.redeem(authorId, 'OLD' + code)).toMatchObject({
      ok: true,
      amountCents: 200,
      balanceCents: 950,
    });
  });

  it('locks the exact confirmed balance and forfeits it once before anonymization', async () => {
    const authorId = await fixture(750);
    const close = (amount: number) =>
      mockDatabase.transaction(async (tx) => {
        await settleAccountClosure(tx, authorId, 'test_' + authorId, amount);
        await tx
          .update(authors)
          .set({ accountClosedAt: new Date() })
          .where(eq(authors.authorId, authorId));
      });
    expect(closureConsent.safeParse({ expectedBalanceCents: 750 }).success).toBe(false);
    await expect(close(500)).rejects.toMatchObject({ code: 'balance_changed' });
    expect((await getDirectBalance(authorId)).balanceCents).toBe(750);
    const attempts = await Promise.allSettled([close(750), close(750)]);
    expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(attempts).toContainEqual(
      expect.objectContaining({
        status: 'rejected',
        reason: expect.objectContaining({ code: 'account_unavailable' }),
      }),
    );
    expect((await getDirectBalance(authorId)).balanceCents).toBe(0);
    expect(
      await mockDatabase
        .select()
        .from(directWalletLedger)
        .where(
          and(eq(directWalletLedger.authorId, authorId), eq(directWalletLedger.kind, 'forfeit')),
        ),
    ).toMatchObject([{ amountCents: -750 }]);
    await expect(
      reserveDirectOrder(authorId, checkoutRequest('text_edits'), checkout),
    ).rejects.toMatchObject({ code: 'account_unavailable' });
  });
  it('blocks closure during a pending payment', async () => {
    const authorId = await fixture(100);
    await reserveDirectOrder(authorId, checkoutRequest('text_edits'), checkout);
    const { balanceCents } = await getDirectBalance(authorId);
    await expect(
      mockDatabase.transaction((tx) =>
        settleAccountClosure(tx, authorId, 'test_' + authorId, balanceCents),
      ),
    ).rejects.toMatchObject({ code: 'pending_activity' });
  });
  it('keeps another purchaser’s public self-print reservation and run intact during account closure', async () => {
    const owner = await fixture(),
      buyer = await fixture(400),
      storyId = await story(owner, 'published');
    await mockDatabase.update(stories).set({ isPublic: true }).where(eq(stories.storyId, storyId));
    const order = await reserveDirectOrder(
      buyer,
      {
        product: 'self_print',
        targetId: storyId,
        useWallet: true,
        requestKey: randomUUID(),
      },
      checkout,
    );
    const close = () =>
      mockDatabase.transaction((tx) => settleAccountClosure(tx, owner, 'test_' + owner, 0));
    await expect(close()).rejects.toMatchObject({ code: 'pending_activity' });
    const runId = randomUUID();
    await consumeDirectOrder({
      authorId: buyer,
      orderId: order.id,
      product: 'self_print',
      actionId: runId,
      targetId: storyId,
    });
    await mockDatabase.insert(productGenerationRequests).values({
      authorId: buyer,
      storyId,
      runId,
      actionType: 'self_print',
      status: 'running',
      fundingSource: 'direct_payment',
      creditsSpent: 0,
      idempotencyKey: runId,
    });
    await expect(close()).rejects.toMatchObject({ code: 'pending_activity' });
  });
  it.each(['story', 'product'] as const)(
    'queues a late %s failure exactly once without spending or refunding',
    async (scope) => {
      const authorId = await fixture(100);
      const input = { authorId, runId: randomUUID(), storyId: randomUUID(), creditsSpent: 3 };
      for (let i = 0; i < 2; i++)
        expect(await mockDatabase.transaction((tx) => reviewLegacyFailure(tx, scope, input))).toBe(
          false,
        );
      expect(
        await mockDatabase
          .select()
          .from(paymentReviews)
          .where(eq(paymentReviews.authorId, authorId)),
      ).toHaveLength(1);
      expect((await getDirectBalance(authorId)).balanceCents).toBe(100);
      expect(
        await mockDatabase.select().from(creditLedger).where(eq(creditLedger.authorId, authorId)),
      ).toHaveLength(0);
    },
  );

  it('reconciles post-opening terminal failures from SGW without touching earlier records', async () => {
    const authorId = await fixture(100),
      storyId = await story(authorId),
      runId = randomUUID();
    const request = {
      authorId,
      storyId,
      creditsSpent: 3,
      status: 'failed' as const,
      terminalAt: new Date(),
      idempotencyKey: runId,
      runId,
    };
    await mockDatabase.insert(storyGenerationRequests).values(request);
    await mockDatabase.insert(productGenerationRequests).values([
      { ...request, actionType: 'self_print' },
      {
        ...request,
        runId: randomUUID(),
        idempotencyKey: randomUUID(),
        actionType: 'audiobook_generation',
        terminalAt: new Date(0),
      },
    ]);
    const close = () =>
      mockDatabase.transaction((tx) => settleAccountClosure(tx, authorId, 'test_' + authorId, 100));
    await expect(close()).rejects.toMatchObject({ code: 'pending_activity' });
    await reviewLateWorkflowFailures();
    await expect(close()).rejects.toMatchObject({ code: 'pending_activity' });
    expect(await reviewLateWorkflowFailures()).toBe(0);
    expect(
      await mockDatabase.select().from(paymentReviews).where(eq(paymentReviews.authorId, authorId)),
    ).toHaveLength(2);
    expect((await getDirectBalance(authorId)).balanceCents).toBe(100);
  });
  it('grants once, reconciles the receipt during a pause, rejects mismatches and closes with explicit consent', async () => {
    const authorId = await fixture(500),
      requestKey = randomUUID(),
      userId = 'test_' + authorId;
    const cmd = (operation: string, amountCents = 250) =>
      adminCommand(
        new Request('https://app.example.test', {
          method: 'POST',
          body: JSON.stringify({
            operation,
            authorId,
            requestKey,
            amountCents,
            reason: 'Synthetic grant',
          }),
        }),
      );
    const [first, second] = await Promise.all([cmd('grant'), cmd('grant')]);
    const receipt = await first.json();
    expect(receipt).toMatchObject({ ok: true, entryId: expect.any(String), amountCents: 250 });
    expect(await second.json()).toEqual(receipt);
    expect((await cmd('grant', 200)).status).toBe(409);
    expect((await cmd('grant', 250.5)).status).toBe(400);
    expect(await (await cmd('overview')).json()).toMatchObject({
      wallet: { balanceCents: 750 },
      customer: { eligible: true, authorId },
    });
    expect(
      await mockDatabase.select().from(paymentOrders).where(eq(paymentOrders.authorId, authorId)),
    ).toHaveLength(0);
    process.env.DIRECT_PAYMENTS_ENABLED = 'false';
    try {
      expect((await cmd('grant')).status).toBe(409);
      expect(await (await cmd('grantStatus')).json()).toMatchObject({
        applied: true,
        entryId: receipt.entryId,
        amountCents: 250,
      });
      await expect(
        reserveDirectOrder(authorId, checkoutRequest('text_edits'), checkout),
      ).rejects.toMatchObject({ code: 'direct_payments_disabled' });
    } finally {
      process.env.DIRECT_PAYMENTS_ENABLED = 'true';
    }
    const completedPrint = await printFixture(authorId, await story(authorId));
    await mockDatabase
      .update(printRequests)
      .set({ status: 'delivered' })
      .where(eq(printRequests.id, completedPrint.request.id));
    await mockDatabase
      .update(printFulfillments)
      .set({
        status: 'delivered',
        emailVariables: { email: checkout.email },
        shippingSnapshot: { city: 'Lisbon' },
        receiptNextAttemptAt: new Date(),
      })
      .where(eq(printFulfillments.printRequestId, completedPrint.request.id));
    mockClerkAuth.mockResolvedValue({ userId });
    const origin = new URL(process.env.NEXT_PUBLIC_BASE_URL || 'https://app.example.test').origin;
    const close = (body: unknown) =>
      deleteAccount(
        new Request(origin + '/api/user/delete-account', {
          method: 'DELETE',
          headers: { origin },
          body: JSON.stringify(body),
        }),
      );
    expect((await close({})).status).toBe(400);
    const consent = { expectedUserId: userId, expectedBalanceCents: 750, confirmForfeit: true };
    expect((await close({ ...consent, expectedBalanceCents: 500 })).status).toBe(409);
    expect((await close(consent)).status).toBe(409);
    expect(mockClerkDelete).not.toHaveBeenCalled();
    await mockDatabase
      .update(printFulfillments)
      .set({ receiptNextAttemptAt: null })
      .where(eq(printFulfillments.printRequestId, completedPrint.request.id));
    expect((await close({ expectedBalanceCents: 750, confirmForfeit: true })).status).toBe(400);
    expect((await close({ ...consent, expectedUserId: 'another-account' })).status).toBe(409);
    expect(mockClerkDelete).not.toHaveBeenCalled();
    expect((await getDirectBalance(authorId)).balanceCents).toBe(750);
    expect((await close(consent)).status).toBe(200);
    expect(mockClerkDelete).toHaveBeenCalledWith(userId);
    expect(
      await mockDatabase
        .select()
        .from(printFulfillments)
        .where(eq(printFulfillments.printRequestId, completedPrint.request.id)),
    ).toMatchObject([
      { shippingSnapshot: { anonymized: true }, emailVariables: { anonymized: true } },
    ]);
    expect((await getDirectBalance(authorId)).balanceCents).toBe(0);
    expect((await cmd('grant')).status).toBe(409);
    expect(await (await cmd('grantStatus')).json()).toMatchObject({
      applied: true,
      entryId: receipt.entryId,
    });
  });

  it('preserves tax facts without operational contact information', () => {
    const email = 'contact@example.invalid';
    const safe = financialEvidence({
      session: {
        payment_intent: { id: 'pi_test', payment_method: { billing_details: { email } } },
      },
      direct: { email, product: 'ebook' },
      stripe: { customerDetails: { email, address: { country: 'PT', line1: 'Private Street' } } },
      printDestination: { country: 'PT', providerMode: 'manual' },
    });
    expect(JSON.stringify(safe)).not.toContain(email);
    expect(JSON.stringify(safe)).not.toContain('Private Street');
    expect(safe).toMatchObject({
      session: { payment_intent: 'pi_test' },
      direct: { product: 'ebook' },
      stripe: { customerDetails: { address: { country: 'PT' } } },
      printDestination: { country: 'PT' },
    });
  });
  it('prevents account closure while a completed purchase still needs fiscal processing', async () => {
    const authorId = await fixture(100),
      order = await reserveDirectOrder(authorId, checkoutRequest('text_edits'), checkout);
    await confirmExternal(order);
    await expect(
      mockDatabase.transaction((tx) => settleAccountClosure(tx, authorId, 'test_' + authorId, 0)),
    ).rejects.toMatchObject({ code: 'pending_activity' });
  });

  it('freezes new spending and grants without forfeiting an external deletion under review', async () => {
    const authorId = await fixture(500);
    const id = 'test_' + authorId;
    await Promise.all(
      [1, 2].map(() => mockDatabase.transaction((tx) => holdExternalClosure(tx, id))),
    );
    expect(
      await mockDatabase.select().from(paymentReviews).where(eq(paymentReviews.authorId, authorId)),
    ).toMatchObject([{ reason: 'external_closure_review' }]);
    expect(await authorService.getAuthorByClerkId(id)).toBeUndefined();
    await expect(
      authorService.syncUserOnSignIn({
        id,
        emailAddresses: [{ id: 'a', emailAddress: authorId + '@example.invalid' }],
      }),
    ).rejects.toThrow();
    await expect(
      authorService.syncUserOnSignIn({
        id: 'other_' + authorId,
        emailAddresses: [{ id: 'a', emailAddress: authorId + '@example.invalid' }],
      }),
    ).rejects.toThrow('Account unavailable');
    const cmd = (operation: string) =>
      adminCommand(
        new Request('https://app.example.test', {
          method: 'POST',
          body: JSON.stringify({
            operation,
            authorId,
            requestKey: randomUUID(),
            amountCents: 250,
            reason: 'Synthetic grant',
          }),
        }),
      );
    expect((await cmd('grant')).status).toBe(409);
    expect(await (await cmd('overview')).json()).toMatchObject({ customer: { eligible: false } });
    await expect(
      reserveDirectOrder(authorId, checkoutRequest('text_edits'), checkout),
    ).rejects.toMatchObject({ code: 'account_unavailable' });
    expect((await getDirectBalance(authorId)).balanceCents).toBe(500);
  });
  async function story(authorId: string, status: 'draft' | 'published' = 'draft') {
    const [row] = await mockDatabase
      .insert(stories)
      .values({ authorId, title: 'Test story', status })
      .returning();
    return row.storyId;
  }

  function checkoutRequest(product: 'ebook' | 'audiobook' | 'text_edits', targetId?: string) {
    return { product, targetId, requestKey: randomUUID(), useWallet: true };
  }

  function stripeSession(
    order: DirectOrder,
    paid: boolean,
    {
      billingCountry = 'PT',
      taxCountry = 'PT',
    }: { billingCountry?: string; taxCountry?: 'PT' | 'GB' } = {},
  ): Stripe.Checkout.Session {
    const tax = paid && taxCountry === 'PT' ? Math.round((order.stripeCents * 23) / 123) : 0;
    return {
      id: `cs_${order.id}`,
      url: 'https://checkout.stripe.example/sandbox',
      status: paid ? 'complete' : 'open',
      mode: 'payment',
      currency: 'eur',
      amount_total: order.stripeCents,
      client_reference_id: order.id,
      metadata: {
        mythoriaDirectOrderId: order.id,
        mythoriaAuthorId: order.authorId,
        mythoriaOrderId: order.id,
      },
      payment_status: paid ? 'paid' : 'unpaid',
      customer_details: paid ? { address: { country: billingCountry } } : null,
      payment_intent: paid
        ? {
            id: `pi_${order.id}`,
            payment_method: { type: 'card' },
            latest_charge: {
              id: `ch_${order.id}`,
              amount: order.stripeCents,
              amount_refunded: 0,
              currency: 'eur',
              balance_transaction: { fee: 27, currency: 'eur' },
            },
          }
        : null,
      automatic_tax: { enabled: true, status: paid ? 'complete' : null },
      total_details: {
        amount_tax: tax,
        amount_shipping: 0,
        amount_discount: 0,
        ...(paid && {
          breakdown: {
            taxes: [
              {
                amount: tax,
                taxable_amount: order.stripeCents - tax,
                taxability_reason: taxCountry === 'PT' ? 'standard_rated' : 'not_collecting',
                rate: {
                  percentage: taxCountry === 'PT' ? 23 : 20,
                  effective_percentage: taxCountry === 'PT' ? 23 : 0,
                  inclusive: true,
                  tax_type: 'vat',
                  rate_type: 'percentage',
                  country: taxCountry,
                  jurisdiction: taxCountry === 'PT' ? 'Portugal' : 'United Kingdom',
                  jurisdiction_level: 'country',
                  state: null,
                },
              },
            ],
          },
        }),
      },
    } as unknown as Stripe.Checkout.Session;
  }

  async function confirmExternal(
    order: DirectOrder,
    {
      billingCountry = 'PT',
      taxCountry = 'PT',
      autoPrint = false,
    }: { billingCountry?: string; taxCountry?: 'PT' | 'GB'; autoPrint?: boolean } = {},
  ) {
    const open = stripeSession(order, false);
    mockStripe.checkout.sessions.create.mockResolvedValue(open);
    const pending = await syncDirectStripeOrder(order, true);
    expect(pending.checkoutUrl).toBe(open.url);
    expect(mockStripe.checkout.sessions.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ client_reference_id: order.id }),
      { idempotencyKey: `direct-order:${order.id}` },
    );
    const settled = stripeSession(order, true, { billingCountry, taxCountry });
    mockStripe.checkout.sessions.retrieve.mockResolvedValue({
      ...settled,
      amount_total: settled.amount_total! + 1,
    });
    await expect(syncDirectStripeOrder(order)).rejects.toMatchObject({
      code: 'direct_session_mismatch',
    });
    expect((await getOwnedDirectOrder(order.authorId, order.id)).status).toBe('pending_payment');
    mockStripe.checkout.sessions.retrieve.mockResolvedValue(settled);
    const event = { type: 'checkout.session.completed', data: { object: settled } } as Stripe.Event;
    await Promise.all([handleDirectStripeEvent(event), handleDirectStripeEvent(event)]);
    expect(mockStripe.checkout.sessions.retrieve).toHaveBeenLastCalledWith(settled.id, {
      expand: expect.arrayContaining(['total_details.breakdown']),
    });
    expect(
      await mockDatabase
        .select()
        .from(paymentEvents)
        .where(
          and(
            eq(paymentEvents.orderId, order.id),
            eq(paymentEvents.eventType, 'payment_completed'),
          ),
        ),
    ).toHaveLength(1);
    const [payment] = await mockDatabase
      .select()
      .from(paymentOrders)
      .where(eq(paymentOrders.orderId, order.id));
    expect(payment).toMatchObject({
      amount: order.stripeCents,
      status: 'completed',
      metadata: {
        stripe: {
          customerDetails: { address: { country: billingCountry } },
          feeCents: 27,
          feeCurrency: 'eur',
          taxSnapshot: {
            status: 'complete',
            taxes:
              taxCountry === 'PT'
                ? [{ rate: 23, reason: 'standard_rated', country: 'PT' }]
                : [{ rate: 0, reason: 'not_collecting', country: 'GB' }],
          },
        },
      },
    });
    expect(
      await mockDatabase
        .select()
        .from(referralOutbox)
        .where(eq(referralOutbox.dedupeKey, `payment-fiscal:${order.id}`)),
    ).toMatchObject([{ kind: 'payment-fiscal-document', payload: { orderId: order.id } }]);
    const expectedStatus =
      autoPrint || order.product === 'image_edits' || order.product === 'text_edits'
        ? 'consumed'
        : 'ready';
    expect((await getOwnedDirectOrder(order.authorId, order.id)).status).toBe(expectedStatus);
    return payment;
  }

  it('holds missing VAT and uses the confirmed rate on a 50-cent Stripe remainder', async () => {
    const authorId = await fixture(200);
    const order = await reserveDirectOrder(authorId, checkoutRequest('text_edits'), checkout);
    expect(order.stripeCents).toBe(50);
    const payment = await confirmExternal(order);
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const held = await fiscalDocumentService.issueForCompletedStripeOrder({
        ...payment,
        metadata: { stripe: { totalDetails: { amount_tax: 9 } } },
      });
      expect(held).toMatchObject({
        status: 'failed',
        lastError: expect.stringContaining('requires fiscal review'),
      });
      const draft = await fiscalDocumentService.issueForCompletedStripeOrder(payment);
      expect(draft).toMatchObject({ status: 'draft', taxId: '1', vatRate: '23.00' });
    } finally {
      log.mockRestore();
    }
  });

  it('settles a UK payment and holds invoicing when Stripe reports uncollected VAT', async () => {
    const authorId = await fixture(200);
    const order = await reserveDirectOrder(authorId, checkoutRequest('text_edits'), checkout);
    const payment = await confirmExternal(order, { billingCountry: 'GB', taxCountry: 'GB' });
    expect(await getDirectBalance(authorId)).toMatchObject({ purchasedTextEdits: 20 });
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const held = await fiscalDocumentService.issueForCompletedStripeOrder(payment);
      expect(held).toMatchObject({
        status: 'failed',
        lastError: expect.stringContaining('requires fiscal review'),
      });
    } finally {
      log.mockRestore();
    }
  });

  it('records only the Stripe portion for a referred three-pack purchase and skips wallet-only settlement', async () => {
    const authorId = await fixture(623);
    const [owner] = await mockDatabase
      .insert(referralOwners)
      .values({
        displayName: 'Test referrer',
        contactEmailNormalized: 'referrer@example.invalid',
        preferredLocale: 'en-US',
        createdByActorType: 'system',
        createdByActorId: 'test',
      })
      .returning();
    const [code] = await mockDatabase
      .insert(referralCodes)
      .values({
        referralOwnerId: owner.referralOwnerId,
        code: `TEST-${owner.referralOwnerId.slice(0, 8).toUpperCase()}`,
      })
      .returning();
    await mockDatabase.insert(referralTerms).values({
      referralOwnerId: owner.referralOwnerId,
      commissionRateBps: 1000,
      effectiveFrom: new Date(Date.now() - 86400000),
      programPolicyVersion: 'test',
      createdByActorType: 'system',
      createdByActorId: 'test',
    });
    await mockDatabase.insert(referralAssignments).values({
      authorId,
      referralCodeId: code.referralCodeId,
      source: 'manual',
      changedByActorType: 'system',
      changedByActorId: 'test',
    });
    const choiceAt = new Date(Date.now() - 10_000);
    const sessionId = Math.floor(choiceAt.getTime() / 1000);
    const [receipt] = await mockDatabase
      .insert(analyticsAttributions)
      .values({
        authorId,
        clientId: '100.200',
        sessionId,
        engagementTimeMsec: 500,
        consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
        consentVersion: 3,
        consentChoiceAt: choiceAt,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();
    const checkoutWithConsent = {
      ...checkout,
      metadata: {
        analytics: {
          client_id: receipt.clientId,
          session_id: sessionId,
          attribution_id: receipt.attributionId,
          analytics_storage: 'granted',
          ad_user_data: 'denied',
          ad_personalization: 'denied',
          engagement_time_msec: 500,
          consent_version: 3,
          consent_granted_at: choiceAt.toISOString(),
          captured_at: new Date().toISOString(),
        },
      },
    };
    const cash = await reserveDirectOrder(
      authorId,
      {
        ...checkoutRequest('text_edits'),
        options: { packs: 3 },
      },
      checkoutWithConsent,
    );
    expect(cash).toMatchObject({ priceCents: 750, walletCents: 623, stripeCents: 127 });
    const payment = await confirmExternal(cash);
    expect(mockStripe.checkout.sessions.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        line_items: [
          expect.objectContaining({
            price_data: expect.objectContaining({
              unit_amount: 127,
              tax_behavior: 'inclusive',
              product_data: expect.objectContaining({ tax_code: 'txcd_00000003' }),
            }),
          }),
        ],
      }),
      { idempotencyKey: `direct-order:${cash.id}` },
    );
    expect(payment.creditBundle).toMatchObject({
      directProduct: 'text_edits',
      directWalletCents: 623,
      packCount: 3,
      unitsAdded: 60,
    });
    expect(
      await mockDatabase
        .select()
        .from(referralSnapshots)
        .where(eq(referralSnapshots.paymentOrderId, cash.id)),
    ).toMatchObject([{ referralOwnerId: owner.referralOwnerId, purchaseKind: 'first' }]);
    expect(
      await mockDatabase
        .select()
        .from(referralCommissions)
        .where(eq(referralCommissions.paymentOrderId, cash.id)),
    ).toMatchObject([{ netCommissionCents: 13, grossAmountCents: 127, commissionBasisCents: 127 }]);
    expect(
      await mockDatabase
        .select()
        .from(analyticsOutbox)
        .where(eq(analyticsOutbox.dedupeKey, `purchase:${cash.id}`)),
    ).toMatchObject([
      {
        attributionId: receipt.attributionId,
        sessionId,
        params: { value: 1.03, tax: 0.24, items: [{ item_id: 'direct_text_edits', price: 1.03 }] },
      },
    ]);
    expect(
      await mockDatabase
        .select()
        .from(analyticsOutbox)
        .where(eq(analyticsOutbox.dedupeKey, `begin_checkout:${cash.id}`)),
    ).toMatchObject([
      {
        attributionId: receipt.attributionId,
        sessionId,
        params: { transaction_id: cash.id, items: [{ item_id: 'direct_text_edits' }] },
      },
    ]);
    const fiscal = buildKeyInvoiceDocumentPayload({
      orderId: cash.id,
      docType: '34',
      paymentMethodId: 'STRIPE',
      taxId: 'VAT',
      customer: { mode: 'final_consumer', source: {} },
      docDate: new Date(),
      lines: lineItemsFromOrder(payment),
      productIdsByPackageKey: { direct_text_edits: 'KI-TEXT' },
    });
    expect(fiscal.DocLines).toEqual([
      {
        IdProduct: 'KI-TEXT',
        ProductName: '60 edições de texto com IA (parcela paga via Stripe)',
        Qty: '1',
        Price: '1.27',
        IdTax: 'VAT',
      },
    ]);
    expect((await getDirectBalance(authorId)).purchasedTextEdits).toBe(60);

    await mockDatabase.transaction(async (tx) => {
      await lockDirectAuthor(tx, authorId);
      await applyWalletEntry(tx, {
        authorId,
        amountCents: 250,
        kind: 'grant',
        idempotencyKey: 'cash-free',
      });
    });
    const wallet = await reserveDirectOrder(
      authorId,
      checkoutRequest('text_edits'),
      checkoutWithConsent,
    );
    expect(wallet).toMatchObject({ stripeCents: 0, status: 'consumed', paymentOrderId: null });
    expect(
      await mockDatabase.select().from(paymentOrders).where(eq(paymentOrders.orderId, wallet.id)),
    ).toHaveLength(0);
    expect(
      await mockDatabase
        .select()
        .from(referralCommissions)
        .where(eq(referralCommissions.paymentOrderId, wallet.id)),
    ).toHaveLength(0);
    expect(
      await mockDatabase
        .select()
        .from(referralOutbox)
        .where(eq(referralOutbox.dedupeKey, `payment-fiscal:${wallet.id}`)),
    ).toHaveLength(0);
    expect(
      await mockDatabase
        .select()
        .from(analyticsOutbox)
        .where(eq(analyticsOutbox.dedupeKey, `purchase:${wallet.id}`)),
    ).toHaveLength(0);
    expect((await getDirectBalance(authorId)).purchasedTextEdits).toBe(80);
  });

  it('reserves one free eBook across simultaneous drafts and reuses a stable checkout attempt', async () => {
    const authorId = await fixture(0, true);
    const a = checkoutRequest('ebook', await story(authorId));
    const b = checkoutRequest('ebook', await story(authorId));
    expect((await quoteDirectOrder(authorId, a)).priceCents).toBe(0);
    const orders = await Promise.all([
      reserveDirectOrder(authorId, a, checkout),
      reserveDirectOrder(authorId, b, checkout),
    ]);
    expect(orders.map((order) => order.priceCents).sort()).toEqual([0, 500]);
    expect((await reserveDirectOrder(authorId, a, checkout)).id).toBe(orders[0].id);
    const gift = orders.find((order) => order.isFree)!;
    expect((await getDirectBalance(authorId)).freeEbooks).toBe(0);
    await cancelDirectOrder(authorId, gift.id);
    expect((await getDirectBalance(authorId)).freeEbooks).toBe(1);
    await expect(getOwnedDirectOrder(await fixture(), gift.id)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('uses free edit units first and restores the original split once after a failed translation', async () => {
    const authorId = await fixture(250, true);
    const input = checkoutRequest('text_edits');
    const order = await reserveDirectOrder(authorId, input, checkout);
    expect(order.status).toBe('consumed');
    expect((await reserveDirectOrder(authorId, input, checkout)).id).toBe(order.id);
    const actionId = `${randomUUID()}:1`;
    const spend = { authorId, actionId, product: 'translation' as const, units: 8 };
    await Promise.all([spendDirectEntitlement(spend), spendDirectEntitlement(spend)]);
    expect(await getDirectBalance(authorId)).toMatchObject({
      balanceCents: 0,
      freeTextEdits: 0,
      purchasedTextEdits: 17,
    });
    await Promise.all([restoreDirectEntitlement(spend), restoreDirectEntitlement(spend)]);
    expect(await getDirectBalance(authorId)).toMatchObject({
      freeTextEdits: 5,
      purchasedTextEdits: 20,
    });
  });

  async function mixedTextPack(authorId: string) {
    const order = await reserveDirectOrder(authorId, checkoutRequest('text_edits'), checkout);
    expect(order).toMatchObject({ walletCents: 100, stripeCents: 150 });
    await confirmExternal(order);
    return order;
  }

  function mockPackRefund(order: DirectOrder, status: 'pending' | 'succeeded' = 'succeeded') {
    mockStripe.refunds.create.mockImplementation(async (request) => ({
      id: `re_${order.id}`,
      status,
      amount: request.amount,
      currency: 'eur',
      charge: `ch_${order.id}`,
      metadata: request.metadata,
    }));
    const charge = {
      id: `ch_${order.id}`,
      amount: order.stripeCents,
      amount_refunded: order.stripeCents,
      currency: 'eur',
      payment_intent: `pi_${order.id}`,
      metadata: { mythoriaDirectOrderId: order.id },
    };
    mockStripe.charges.retrieve.mockResolvedValue(charge);
    return { type: 'charge.refunded', data: { object: charge } } as unknown as Stripe.Event;
  }

  async function reserveTranslation(authorId: string, storyId: string, chapterNumbers: number[]) {
    const jobId = randomUUID();
    await mockDatabase.transaction(async (tx) => {
      for (const chapter of chapterNumbers) {
        await spendDirectEntitlement(
          { authorId, actionId: `${jobId}:${chapter}`, product: 'translation' },
          tx,
        );
      }
      await tx.insert(directEditJobs).values({
        jobId,
        authorId,
        storyId,
        product: 'translation',
        requestFingerprint: 'refund-test',
        chapterNumbers,
      });
    });
    return jobId;
  }

  it('flags a refund arriving before the fiscal worker and deduplicates replayed charges', async () => {
    const order = await mixedTextPack(await fixture(100));
    const event = mockPackRefund(order);
    await handleDirectStripeEvent(event);
    await handleDirectStripeEvent(event);
    const [payment] = await mockDatabase
      .select()
      .from(paymentOrders)
      .where(eq(paymentOrders.orderId, order.id));
    const held = await fiscalDocumentService.issueForCompletedStripeOrder(payment);
    expect(held).toMatchObject({ status: 'credit_note_required', docNum: null });
    const events = await mockDatabase
      .select()
      .from(fiscalDocumentEvents)
      .where(eq(fiscalDocumentEvents.orderId, order.id));
    expect(events.filter((e) => e.eventType === 'stripe_refund_settled')).toHaveLength(1);
    expect(events.some((e) => e.eventType === 'insert_document_requested')).toBe(false);
  });

  it('does not reopen an existing credit note on a legacy charge replay', async () => {
    const order = await mixedTextPack(await fixture(100));
    const event = mockPackRefund(order);
    await mockDatabase.insert(fiscalDocuments).values({
      orderId: order.id,
      authorId: order.authorId,
      status: 'credit_note_issued',
      docType: '34',
      docSeries: `fixture-${order.id}`,
      docNum: '123',
      customerMode: 'final_consumer',
    });
    await mockDatabase.insert(fiscalDocumentEvents).values({
      orderId: order.id,
      eventType: 'refund_completed',
      responsePayload: { charge: event.data.object },
    });
    await handleDirectStripeEvent(event);
    const [document] = await mockDatabase
      .select()
      .from(fiscalDocuments)
      .where(eq(fiscalDocuments.orderId, order.id));
    expect(document.status).toBe('credit_note_issued');
  });

  it('refunds the original wallet contribution once after a failed paid translation', async () => {
    const authorId = await fixture(100);
    const order = await mixedTextPack(authorId);
    const jobId = await reserveTranslation(authorId, await story(authorId), [1]);
    const request = { orderId: order.id, requestKey: randomUUID() };
    const event = mockPackRefund(order);
    await expect(refundExternalDirectOrder(request)).rejects.toMatchObject({
      code: 'direct_pack_edit_in_progress',
    });
    expect(mockStripe.refunds.create).not.toHaveBeenCalled();

    await finishDirectEditJob({ jobId, status: 'failed' });
    await finishDirectEditJob({ jobId, status: 'failed' });
    expect(await getDirectBalance(authorId)).toMatchObject({
      balanceCents: 0,
      purchasedTextEdits: 20,
    });

    await expect(refundExternalDirectOrder(request)).resolves.toMatchObject({
      amountCents: 150,
      status: 'succeeded',
    });
    await refundExternalDirectOrder(request);
    await handleDirectStripeEvent(event);
    expect(mockStripe.refunds.create).toHaveBeenCalledTimes(1);
    expect(await getDirectBalance(authorId)).toMatchObject({
      balanceCents: 100,
      purchasedTextEdits: 0,
    });
    expect(
      await mockDatabase
        .select()
        .from(directWalletLedger)
        .where(eq(directWalletLedger.idempotencyKey, `release:${order.id}`)),
    ).toMatchObject([{ authorId, orderId: order.id, amountCents: 100 }]);
  });

  it('keeps the original wallet contribution after partial translation success and a second purchase', async () => {
    const authorId = await fixture(100);
    const order = await mixedTextPack(authorId);
    const storyId = await story(authorId);
    const jobId = await reserveTranslation(authorId, storyId, [1, 2]);
    await finishDirectEditJob({
      jobId,
      status: 'completed',
      result: { storyId, updatedChapters: [{ chapterNumber: 1 }] },
    });
    const replenishment = await reserveDirectOrder(
      authorId,
      checkoutRequest('text_edits'),
      checkout,
    );
    await confirmExternal(replenishment);
    expect((await getDirectBalance(authorId)).purchasedTextEdits).toBe(39);

    mockPackRefund(order);
    await refundExternalDirectOrder({ orderId: order.id, requestKey: randomUUID() });
    expect(await getDirectBalance(authorId)).toMatchObject({
      balanceCents: 0,
      purchasedTextEdits: 19,
    });
  });

  it('ignores a successful paid spend recorded before the pack capture', async () => {
    const authorId = await fixture(0);
    const earlier = await reserveDirectOrder(authorId, checkoutRequest('text_edits'), checkout);
    await confirmExternal(earlier);
    await spendDirectEntitlement({ authorId, actionId: randomUUID(), product: 'text_edit' });
    await mockDatabase.transaction(async (tx) => {
      await lockDirectAuthor(tx, authorId);
      await applyWalletEntry(tx, {
        authorId,
        amountCents: 100,
        kind: 'grant',
        idempotencyKey: 'fixture',
      });
    });
    const order = await mixedTextPack(authorId);
    mockPackRefund(order);
    await refundExternalDirectOrder({ orderId: order.id, requestKey: randomUUID() });
    expect(await getDirectBalance(authorId)).toMatchObject({
      balanceCents: 100,
      purchasedTextEdits: 19,
    });
  });

  it('does not treat partial or unrelated releases as a full reversal of a spend', async () => {
    const authorId = await fixture(100);
    const otherAuthorId = await fixture();
    const order = await mixedTextPack(authorId);
    const actionId = randomUUID();
    await spendDirectEntitlement({ authorId, actionId, product: 'text_edit', units: 2 });
    // Populate unmatched releases so aggregate inventory looks completely restored.
    await mockDatabase.transaction(async (tx) => {
      for (const [author, action, units] of [
        [authorId, actionId, 1],
        [authorId, randomUUID(), 1],
        [otherAuthorId, actionId, 2],
      ] as const) {
        await lockDirectAuthor(tx, author);
        await applyEntitlementEntry(tx, {
          authorId: author,
          actionId: action,
          kind: 'release',
          product: 'text_edit',
          purchasedTextEdits: units,
        });
      }
    });
    expect((await getDirectBalance(authorId)).purchasedTextEdits).toBe(20);
    mockPackRefund(order);
    await refundExternalDirectOrder({ orderId: order.id, requestKey: randomUUID() });
    expect(await getDirectBalance(authorId)).toMatchObject({
      balanceCents: 0,
      purchasedTextEdits: 0,
    });
    expect((await getDirectBalance(otherAuthorId)).purchasedTextEdits).toBe(2);
  });

  it('holds paid edits while a full pack refund is pending and leaves free edits available', async () => {
    const authorId = await fixture(100, true);
    const order = await mixedTextPack(authorId);
    mockPackRefund(order, 'pending');
    const request = { orderId: order.id, requestKey: randomUUID() };
    await expect(refundExternalDirectOrder(request)).resolves.toMatchObject({ status: 'pending' });
    await spendDirectEntitlement({
      authorId,
      actionId: randomUUID(),
      product: 'text_edit',
      units: 5,
    });
    const paid = { authorId, actionId: randomUUID(), product: 'text_edit' as const };
    await expect(spendDirectEntitlement(paid)).rejects.toMatchObject({
      code: 'direct_pack_refund_in_progress',
    });
    mockStripe.refunds.retrieve.mockResolvedValue({
      ...(await mockStripe.refunds.create.mock.results[0].value),
      status: 'failed',
    });
    await expect(refundExternalDirectOrder(request)).resolves.toMatchObject({ status: 'failed' });
    await spendDirectEntitlement(paid);
    expect((await getDirectBalance(authorId)).purchasedTextEdits).toBe(19);
  });

  it('reopens the same paid or free story after its latest generation terminates', async () => {
    const authorId = await fixture(0, true);
    const targetId = await story(authorId);
    const input = checkoutRequest('ebook', targetId);
    const order = await reserveDirectOrder(authorId, input, checkout);
    const actionId = randomUUID();
    await mockDatabase.transaction(async (tx) => {
      await consumeDirectOrder(
        { authorId, orderId: order.id, targetId, actionId, product: 'ebook' },
        tx,
      );
      await tx.insert(storyGenerationRequests).values({
        runId: actionId,
        authorId,
        storyId: targetId,
        directOrderId: order.id,
        creditsSpent: 0,
        idempotencyKey: actionId,
        status: 'failed',
        terminalAt: new Date(),
      });
      await tx
        .update(stories)
        .set({ status: 'writing', storyGenerationStatus: 'failed' })
        .where(eq(stories.storyId, targetId));
    });
    expect(await quoteDirectOrder(authorId, input)).toMatchObject({ priceCents: 0, isFree: true });
    expect((await getOwnedDirectOrder(authorId, order.id)).status).toBe('ready');
    expect(
      (await mockDatabase.select().from(stories).where(eq(stories.storyId, targetId)))[0]?.status,
    ).toBe('draft');
    expect(
      (await reserveDirectOrder(authorId, { ...input, requestKey: randomUUID() }, checkout)).id,
    ).toBe(order.id);
  });

  it('verifies a hybrid charge once and converts only a failed unused order with fresh consent', async () => {
    const authorId = await fixture(280);
    const targetId = await story(authorId, 'published');
    const checkoutInput = checkoutRequest('audiobook', targetId);
    await expect(
      reserveDirectOrder(
        authorId,
        {
          ...checkoutInput,
          expected: { priceCents: 300, walletCents: 280, stripeCents: 20 },
        },
        checkout,
      ),
    ).rejects.toMatchObject({ code: 'quote_changed' });
    const order = await reserveDirectOrder(authorId, checkoutInput, checkout);
    expect(order).toMatchObject({ walletCents: 250, stripeCents: 50, status: 'pending_payment' });
    const action = {
      authorId,
      orderId: order.id,
      actionId: randomUUID(),
      targetId,
      product: 'audiobook' as const,
    };
    await expect(consumeDirectOrder(action)).rejects.toMatchObject({ status: 402 });
    await confirmExternal(order);
    expect((await consumeDirectOrder(action)).status).toBe('consumed');
    expect((await consumeDirectOrder(action)).status).toBe('consumed');
    await expect(consumeDirectOrder({ ...action, actionId: randomUUID() })).rejects.toMatchObject({
      status: 402,
    });
    const [refund] = await mockDatabase
      .insert(directOrderRefunds)
      .values({ orderId: order.id, requestKey: randomUUID(), amountCents: 50 })
      .returning();
    await expect(consumeDirectOrder(action)).rejects.toMatchObject({ status: 402 });
    await mockDatabase
      .update(directOrderRefunds)
      .set({ status: 'failed' })
      .where(eq(directOrderRefunds.id, refund.id));
    expect((await consumeDirectOrder(action)).status).toBe('consumed');
    await restoreDirectOrder(action);
    const restored = await getOwnedDirectOrder(authorId, order.id);
    const consent = {
      consent: true as const,
      restoredAt: restored.restoredAt!.toISOString(),
      expectedCents: 50,
    };
    await expect(
      restoreDirectOrderToBalance(authorId, order.id, { ...consent, expectedCents: 51 }),
    ).rejects.toMatchObject({ code: 'direct_balance_restore_changed' });
    const results = await Promise.all([
      restoreDirectOrderToBalance(authorId, order.id, consent),
      restoreDirectOrderToBalance(authorId, order.id, consent),
    ]);
    expect(results.map((row) => row.balanceConvertedCents)).toEqual([50, 50]);
    expect((await getDirectBalance(authorId)).balanceCents).toBe(330);
    await expect(
      refundExternalDirectOrder({ orderId: order.id, requestKey: randomUUID() }),
    ).rejects.toMatchObject({ code: 'direct_order_not_refundable' });
    await directReconciliationCandidates();
  });

  it('rejects a Stripe-backed checkout with no configured product tax code before reserving balance', async () => {
    const authorId = await fixture(280);
    const targetId = await story(authorId, 'published');
    const input = checkoutRequest('audiobook', targetId);
    const taxCodes = flags.DIRECT_STRIPE_TAX_CODES_JSON;
    delete process.env.DIRECT_STRIPE_TAX_CODES_JSON;
    try {
      await expect(reserveDirectOrder(authorId, input, checkout)).rejects.toMatchObject({
        code: 'tax_code_missing',
        status: 503,
      });
      expect(await getDirectBalance(authorId)).toMatchObject({ balanceCents: 280 });
      expect(
        await mockDatabase.select().from(directOrders).where(eq(directOrders.authorId, authorId)),
      ).toHaveLength(0);
      expect(mockStripe.checkout.sessions.create).not.toHaveBeenCalled();

      process.env.DIRECT_STRIPE_TAX_CODES_JSON = taxCodes;
      const order = await reserveDirectOrder(authorId, input, checkout);
      delete process.env.DIRECT_STRIPE_TAX_CODES_JSON;
      const open = stripeSession(order, false);
      mockStripe.checkout.sessions.create.mockResolvedValue(open);
      await expect(syncDirectStripeOrder(order, true)).resolves.toMatchObject({
        checkoutUrl: open.url,
      });
      expect(mockStripe.checkout.sessions.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          line_items: [
            expect.objectContaining({
              price_data: expect.objectContaining({
                product_data: expect.objectContaining({ tax_code: 'txcd_00000002' }),
              }),
            }),
          ],
        }),
        { idempotencyKey: `direct-order:${order.id}` },
      );
    } finally {
      process.env.DIRECT_STRIPE_TAX_CODES_JSON = taxCodes;
    }
  });

  it('reserves an original-method refund before touching Stripe and never releases wallet twice', async () => {
    const authorId = await fixture(150);
    const targetId = await story(authorId, 'published');
    const order = await reserveDirectOrder(
      authorId,
      checkoutRequest('audiobook', targetId),
      checkout,
    );
    await confirmExternal(order);
    let resolveProvider!: (value: Stripe.Refund) => void;
    let providerInput!: Stripe.RefundCreateParams;
    let providerCalled!: () => void;
    const began = new Promise<void>((resolve) => {
      providerCalled = resolve;
    });
    const provider = new Promise<Stripe.Refund>((resolve) => {
      resolveProvider = resolve;
    });
    mockStripe.refunds.create.mockImplementation((input) => {
      providerInput = input;
      providerCalled();
      return provider;
    });
    const request = { orderId: order.id, requestKey: randomUUID() };
    const refunded = refundExternalDirectOrder(request);
    await began;
    await expect(
      consumeDirectOrder({
        authorId,
        orderId: order.id,
        targetId,
        product: 'audiobook',
        actionId: randomUUID(),
      }),
    ).rejects.toMatchObject({ status: 402 });
    mockStripe.charges.retrieve.mockResolvedValue({
      id: 'ch_sandbox',
      amount: 150,
      amount_refunded: 150,
      currency: 'eur',
      payment_intent: `pi_${order.id}`,
    });
    resolveProvider({
      id: `re_${order.id}`,
      amount: 150,
      currency: 'eur',
      status: 'succeeded',
      charge: 'ch_sandbox',
      metadata: providerInput.metadata,
    } as Stripe.Refund);
    expect(await refunded).toMatchObject({
      status: 'succeeded',
      amountCents: 150,
      providerRefundId: `re_${order.id}`,
    });
    expect(await refundExternalDirectOrder(request)).toMatchObject({ status: 'succeeded' });
    expect(mockStripe.refunds.create).toHaveBeenCalledTimes(1);
    expect((await getDirectBalance(authorId)).balanceCents).toBe(150);
    expect((await getOwnedDirectOrder(authorId, order.id)).status).toBe('refunded');
    expect(
      (await mockDatabase.select().from(directOrders).where(eq(directOrders.id, order.id)))[0]
        ?.refundedCents,
    ).toBe(150);
  });

  it('refunds the reserved print wallet funds only before supplier dispatch is committed', async () => {
    const authorId = await fixture(500);
    const targetId = await story(authorId, 'published');
    const input = {
      product: 'print' as const,
      targetId,
      requestKey: randomUUID(),
      useWallet: true,
      options: { copies: 1, format: 'softcover' as const, delivery: 'mail' as const },
    };
    const order = await reserveDirectOrder(authorId, input, checkout);
    await confirmExternal(order);
    const actionId = randomUUID();
    const [printer] = await mockDatabase
      .insert(printProviders)
      .values({
        name: 'Test printer',
        companyName: 'Test printer',
        vatNumber: 'test',
        emailAddress: checkout.email,
        phoneNumber: '0',
        address: 'test',
        postalCode: 'test',
        city: 'test',
        country: 'PT',
        prices: {},
        availableCountries: ['PT'],
      })
      .returning();
    await mockDatabase.transaction(async (tx) => {
      await consumeDirectOrder({ authorId, orderId: order.id, actionId, ...input }, tx);
      await tx.insert(printRequests).values({
        id: actionId,
        storyId: targetId,
        authorId,
        pdfUrl: '',
        printProviderId: printer.id,
        printingOptions: { directOrderId: order.id },
      });
      await tx.insert(printFulfillments).values({
        printRequestId: actionId,
        authorId,
        intentId: randomUUID(),
        provider: 'manual',
        binding: 'paperback',
        runId: randomUUID(),
        status: 'manual_dispatching',
        copies: 1,
        creditsSpent: 0,
        shippingSnapshot: {},
        emailVariables: {},
        vendor: { reservationId: randomUUID() },
      });
    });
    await expect(
      refundExternalDirectOrder({ orderId: order.id, requestKey: randomUUID() }),
    ).rejects.toMatchObject({ code: 'direct_print_refund_after_supplier_reservation' });
    expect(mockStripe.refunds.create).not.toHaveBeenCalled();
    await mockDatabase
      .update(printFulfillments)
      .set({ status: 'proof_ready', vendor: null })
      .where(eq(printFulfillments.printRequestId, actionId));
    mockStripe.refunds.create.mockImplementation(async (request) => ({
      id: `re_${order.id}`,
      status: 'succeeded',
      amount: request.amount,
      currency: 'eur',
      charge: 'ch_sandbox',
      metadata: request.metadata,
    }));
    mockStripe.charges.retrieve.mockResolvedValue({
      id: 'ch_sandbox',
      amount: order.stripeCents,
      amount_refunded: order.stripeCents,
      currency: 'eur',
      payment_intent: `pi_${order.id}`,
    });
    await refundExternalDirectOrder({ orderId: order.id, requestKey: randomUUID() });
    expect((await getDirectBalance(authorId)).balanceCents).toBe(500);
    expect((await getOwnedDirectOrder(authorId, order.id)).status).toBe('refunded');
  });

  async function printFixture(
    authorId: string,
    storyId: string,
    directOrderId?: string,
    status: 'pending' | 'awaiting_ticket' = 'pending',
  ) {
    const [printer] = await mockDatabase
      .insert(printProviders)
      .values({
        name: 'Test printer',
        companyName: 'Test printer',
        vatNumber: 'test',
        emailAddress: checkout.email,
        phoneNumber: '0',
        address: 'test',
        postalCode: 'test',
        city: 'test',
        country: 'PT',
        prices: {},
        availableCountries: ['PT'],
      })
      .returning();
    const [request] = await mockDatabase
      .insert(printRequests)
      .values({
        storyId,
        authorId,
        pdfUrl: '',
        printProviderId: printer.id,
        printingOptions: directOrderId ? { directOrderId } : {},
      })
      .returning();
    const ticketId = status === 'pending' ? randomUUID() : null;
    const [fulfillment] = await mockDatabase
      .insert(printFulfillments)
      .values({
        printRequestId: request.id,
        ticketId,
        authorId,
        intentId: randomUUID(),
        provider: 'manual',
        binding: 'paperback',
        runId: randomUUID(),
        status,
        copies: 1,
        creditsSpent: directOrderId ? 0 : 27,
        shippingSnapshot: {},
        emailVariables: {},
      })
      .returning();
    return { request, fulfillment };
  }

  it.each(['webhook', 'lost response', 'scheduler'])(
    'fulfills a paid print without a browser return via %s',
    async (mode) => {
      const lostResponse = mode === 'lost response';
      const authorId = await fixture(100);
      const targetId = await story(authorId, 'published');
      await mockDatabase
        .update(stories)
        .set({ chapterCount: 4 })
        .where(eq(stories.storyId, targetId));
      const [address] = await mockDatabase
        .insert(addresses)
        .values({
          authorId,
          type: 'delivery',
          line1: 'Original street',
          city: 'Porto',
          country: 'PT',
          postalCode: '4000-000',
        })
        .returning();
      await mockDatabase.insert(printProviders).values({
        name: 'Fixture',
        companyName: 'Fixture',
        emailAddress: checkout.email,
        phoneNumber: '1',
        address: 'Example',
        postalCode: '00000',
        city: 'Test',
        country: 'PT',
        prices: {},
        availableCountries: ['PT'],
      });
      const author = { authorId, email: checkout.email, displayName: 'Test' };
      const input = {
        product: 'print' as const,
        targetId,
        requestKey: randomUUID(),
        useWallet: true,
        options: { copies: 1, format: 'softcover', delivery: 'mail' },
        expected: { priceCents: 2700, walletCents: 100, stripeCents: 2600 },
      };
      const { snapshot, destination } = await validateDirectPrintSelection(
        {
          storyId: targetId,
          shippingId: address.addressId,
          printingOption: { serviceCode: 'printedSoftCover' },
          recipientSource: 'someone_else',
          recipient: { name: 'Gift', email: 'gift@example.test', phone_number: '123' },
        },
        author,
        targetId,
        input.options,
      );
      const details = {
        ...checkout,
        printSnapshot: snapshot,
        metadata: { printDestination: destination },
      };
      const order = await reserveDirectOrder(authorId, input, details);
      await mockDatabase
        .update(addresses)
        .set({ line1: 'Edited street' })
        .where(eq(addresses.addressId, address.addressId));
      const changed = { ...snapshot, shipping: { ...snapshot.shipping, street1: 'Edited street' } };
      await expect(
        reserveDirectOrder(
          authorId,
          { ...input, requestKey: randomUUID() },
          { ...details, printSnapshot: changed },
        ),
      ).rejects.toMatchObject({ code: 'print_selection_changed' });
      const form = { ...snapshot.selection, directOrderId: order.id, intentId: input.requestKey };
      await expect(
        startPrintCheckout({ ...form, shippingId: randomUUID() }, author),
      ).rejects.toMatchObject({ code: 'print_selection_changed' });
      const ticketId = randomUUID();
      const attempts: string[] = [];
      const admin = jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
        expect(String(url)).toBe('https://admin.example.test/api/tickets/paid-print');
        const { printRequestId } = JSON.parse(String(options?.body)).orderDetails;
        attempts.push(printRequestId);
        if (lostResponse && attempts.length === 1) throw Error('lost response');
        return Response.json({ id: ticketId, metadata: { printRequestId } });
      });
      try {
        if (mode === 'scheduler') {
          mockStripe.checkout.sessions.create.mockResolvedValue(stripeSession(order, false));
          await syncDirectStripeOrder(order, true);
          mockStripe.checkout.sessions.retrieve.mockResolvedValue(stripeSession(order, true));
          await syncDirectStripeOrder(order);
          expect(attempts).toEqual([]);
          await expect(reconcilePaidPrints()).resolves.toEqual({ scanned: 1, failures: 0 });
        } else await confirmExternal(order, { autoPrint: true });
        const paid = await getOwnedDirectOrder(authorId, order.id);
        expect(attempts).toEqual([paid.actionId]);
        if (lostResponse) {
          await mockDatabase
            .update(directPrintCheckouts)
            .set({ nextAttemptAt: new Date(0) })
            .where(eq(directPrintCheckouts.orderId, order.id));
          await expect(reconcilePaidPrints()).resolves.toEqual({ scanned: 1, failures: 0 });
          expect(attempts).toEqual([paid.actionId, paid.actionId]);
        }
        const rows = await mockDatabase
          .select()
          .from(printFulfillments)
          .where(eq(printFulfillments.authorId, authorId));
        expect(rows).toMatchObject([
          {
            ticketId,
            status: 'pending',
            intentId: input.requestKey,
            shippingSnapshot: { street1: 'Original street', name: 'Gift' },
          },
        ]);
        await expect(startPrintCheckout(form, author)).resolves.toMatchObject({
          duplicate: true,
          request: { id: paid.actionId },
        });
        await expect(reconcilePaidPrints()).resolves.toEqual({ scanned: 0, failures: 0 });
        expect(JSON.stringify(mockStripe.checkout.sessions.create.mock.calls)).not.toContain(
          'Original street',
        );
      } finally {
        admin.mockRestore();
      }
    },
  );

  it('lets only the purchaser recover an awaiting direct print ticket without paying or ordering again', async () => {
    const authorId = await fixture(2700);
    const targetId = await story(authorId, 'published');
    await mockDatabase
      .update(stories)
      .set({ chapterCount: 4 })
      .where(eq(stories.storyId, targetId));
    const input = {
      product: 'print' as const,
      targetId,
      requestKey: randomUUID(),
      useWallet: true,
      options: { copies: 1, format: 'softcover' as const, delivery: 'mail' as const },
    };
    const payment = await reserveDirectOrder(authorId, input, checkout);
    expect(payment).toMatchObject({ stripeCents: 0, walletCents: 2700 });
    const order = await printFixture(authorId, targetId, payment.id, 'awaiting_ticket');
    await consumeDirectOrder({
      authorId,
      orderId: payment.id,
      actionId: order.request.id,
      ...input,
    });
    const recover = { directOrderId: payment.id };
    const ticketId = randomUUID();
    const ticketService = jest
      .spyOn(global, 'fetch')
      .mockRejectedValueOnce(new Error('Admin ticket service unavailable'))
      .mockResolvedValueOnce(
        Response.json({ id: ticketId, metadata: { printRequestId: order.request.id } }),
      );
    try {
      await expect(recoverPrintCheckout(recover, await fixture())).rejects.toMatchObject({
        code: 'print_intent_not_found',
      });
      expect(ticketService).not.toHaveBeenCalled();
      await expect(recoverPrintCheckout(recover, authorId)).rejects.toMatchObject({
        code: 'print_ticket_pending',
      });
      expect(await getPurchaserPrintOrder(authorId, order.request.id)).toBeNull();

      await expect(recoverPrintCheckout(recover, authorId)).resolves.toMatchObject({
        request: { id: order.request.id },
        fulfillment: { status: 'pending', ticketId, intentId: order.fulfillment.intentId },
      });
      await expect(recoverPrintCheckout(recover, authorId)).resolves.toMatchObject({
        request: { id: order.request.id },
        fulfillment: { ticketId },
        duplicate: true,
      });
      expect(ticketService).toHaveBeenCalledTimes(2);
      for (const [url, options] of ticketService.mock.calls) {
        expect(new URL(String(url)).pathname).toBe('/api/tickets/paid-print');
        expect(JSON.parse(String(options?.body))).toMatchObject({
          storyId: targetId,
          userId: authorId,
          orderDetails: { printRequestId: order.request.id },
        });
      }
      expect(await getPurchaserPrintOrder(authorId, order.request.id)).not.toBeNull();
      expect(await getDirectBalance(authorId)).toMatchObject({ balanceCents: 0 });
      expect(
        await mockDatabase.select().from(printRequests).where(eq(printRequests.authorId, authorId)),
      ).toHaveLength(1);
      expect(
        await mockDatabase
          .select()
          .from(directWalletLedger)
          .where(eq(directWalletLedger.orderId, payment.id)),
      ).toMatchObject([{ kind: 'reserve', amountCents: -2700 }]);
    } finally {
      ticketService.mockRestore();
    }
  });

  it.each([0, 500, 5000])(
    'cancels the full order exactly once with %i cents in the wallet',
    async (wallet) => {
      const authorId = await fixture(wallet);
      const targetId = await story(authorId, 'published');
      const input = {
        product: 'print' as const,
        targetId,
        requestKey: randomUUID(),
        useWallet: true,
        options: { copies: 1, format: 'softcover' as const, delivery: 'mail' as const },
      };
      const payment = await reserveDirectOrder(authorId, input, checkout);
      if (payment.stripeCents) await confirmExternal(payment);
      const order = await printFixture(authorId, targetId, payment.id);
      await consumeDirectOrder({
        authorId,
        orderId: payment.id,
        actionId: order.request.id,
        ...input,
      });
      await expect(requestPrintCancellation(randomUUID(), order.request.id)).rejects.toMatchObject({
        status: 404,
      });
      await expect(requestPrintCancellation(authorId, order.request.id)).resolves.toEqual({
        status: 'cancellation_requested',
      });
      await expect(requestPrintCancellation(authorId, order.request.id)).resolves.toEqual({
        status: 'cancellation_requested',
      });
      const reason = 'Purchaser requested cancellation';
      const actor = 'operator@example.invalid';
      const results = await Promise.all([
        cancelPrintBeforeDispatch(order, reason, actor),
        cancelPrintBeforeDispatch(order, 'Late duplicate', actor),
      ]);
      const recorded = results[0].request.printingOptions as { cancellation: { reason: string } };
      expect([reason, 'Late duplicate']).toContain(recorded.cancellation.reason);
      for (const result of results) {
        expect(result.request.status).toBe('cancelled');
        expect(result.fulfillment.status).toBe('cancelled');
        expect(result.fulfillment.nextAutomaticReleaseAt).toBeNull();
        expect(result.fulfillment.receiptNextAttemptAt).toBeInstanceOf(Date);
        expect(result.request.printingOptions).toMatchObject({
          cancellation: {
            reason: recorded.cancellation.reason,
            actor,
            walletCentsReturned: payment.walletCents,
          },
        });
      }
      expect(await getDirectBalance(authorId)).toMatchObject({ balanceCents: wallet });
      const refunds = await mockDatabase
        .select()
        .from(directOrderRefunds)
        .where(eq(directOrderRefunds.orderId, payment.id));
      expect(refunds).toHaveLength(payment.stripeCents ? 1 : 0);
      expect(await listPurchaserPrintOrders(authorId)).toEqual([
        expect.objectContaining({ status: 'cancelled', payment: { cents: payment.priceCents } }),
      ]);
      expect(await getPurchaserPrintOrder(authorId, order.request.id)).toMatchObject({
        status: 'cancelled',
        refund: {
          creditsReturned: 0,
          walletCentsReturned: payment.walletCents,
          externalCentsReturned: 0,
          externalStatus: payment.stripeCents ? 'pending' : null,
        },
      });
      expect(mockStripe.refunds.create).not.toHaveBeenCalled();
      if (payment.stripeCents) {
        expect(refunds[0]).toMatchObject({ status: 'pending', amountCents: payment.stripeCents });
        mockStripe.refunds.create.mockImplementation(async (request) => ({
          id: `re_${payment.id}`,
          status: 'succeeded',
          amount: request.amount,
          currency: 'eur',
          charge: 'ch_sandbox',
          metadata: request.metadata,
        }));
        mockStripe.charges.retrieve.mockResolvedValue({
          id: 'ch_sandbox',
          amount: payment.stripeCents,
          amount_refunded: payment.stripeCents,
          currency: 'eur',
          payment_intent: `pi_${payment.id}`,
        });
        await refundExternalDirectOrder({ orderId: payment.id, requestKey: order.request.id });
        await refundExternalDirectOrder({ orderId: payment.id, requestKey: order.request.id });
        expect(mockStripe.refunds.create).toHaveBeenCalledTimes(1);
        expect(await getDirectBalance(authorId)).toMatchObject({ balanceCents: wallet });
        expect(await getPurchaserPrintOrder(authorId, order.request.id)).toMatchObject({
          status: 'cancelled',
          refund: { externalCentsReturned: payment.stripeCents, externalStatus: null },
        });
      }
      expect((await getOwnedDirectOrder(authorId, payment.id)).status).toBe('refunded');
    },
  );

  it('refuses to cancel or restore funds once a competing supplier reservation commits', async () => {
    const authorId = await fixture(5000);
    const targetId = await story(authorId, 'published');
    const input = {
      product: 'print' as const,
      targetId,
      requestKey: randomUUID(),
      useWallet: true,
      options: { copies: 1, format: 'softcover' as const, delivery: 'mail' as const },
    };
    const payment = await reserveDirectOrder(authorId, input, checkout);
    const order = await printFixture(authorId, targetId, payment.id);
    await consumeDirectOrder({
      authorId,
      orderId: payment.id,
      actionId: order.request.id,
      ...input,
    });
    const ready = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const dispatch = mockDatabase.transaction(async (tx) => {
      await lockDirectAuthor(tx, authorId);
      await tx
        .update(printFulfillments)
        .set({ status: 'manual_dispatching', vendor: { reservationId: randomUUID() } })
        .where(eq(printFulfillments.printRequestId, order.request.id));
      ready.resolve();
      await commit.promise;
    });
    await ready.promise;
    const cancellation = cancelPrintBeforeDispatch(order, 'Too late', 'operator@example.invalid');
    commit.resolve();
    await dispatch;
    await expect(cancellation).rejects.toMatchObject({ code: 'print_cancellation_unavailable' });
    expect(await getDirectBalance(authorId)).toMatchObject({
      balanceCents: 5000 - payment.priceCents,
    });
    expect(
      (await withPrintTicket(order.request.id, order.fulfillment.ticketId!)).request.status,
    ).toBe('requested');
  });

  it.each([false, true])(
    'returns a verified historical print debit to EUR once (marker present: %s)',
    async (converted) => {
      // Session-local copies preserve the suite database and its cutover checkpoint.
      const client = new Client({ connectionString: target });
      await client.connect();
      const previousDatabase = mockDatabase;
      try {
        await client.query(`
        create temp table print_providers (like public.print_providers including all);
        create temp table print_requests (like public.print_requests including all);
        create temp table print_fulfillments (like public.print_fulfillments including all);
        create temp table credit_ledger (like public.credit_ledger including all);
        create temp table author_credit_balances (like public.author_credit_balances including all);
        create temp table direct_entitlement_ledger (like public.direct_entitlement_ledger including all);
        create temp table direct_wallets (like public.direct_wallets including all);
        create temp table direct_wallet_ledger (like public.direct_wallet_ledger including all);
      `);
        mockDatabase = drizzle(client);
        const authorId = randomUUID();
        const storyId = randomUUID();
        const order = await printFixture(authorId, storyId);
        await mockDatabase.insert(authorCreditBalances).values({ authorId, totalCredits: 6 });
        await mockDatabase.insert(creditLedger).values({
          authorId,
          storyId,
          amount: -27,
          creditEventType: 'printOrder',
          idempotencyKey: `print_order:${order.request.id}`,
        });
        if (converted) {
          await mockDatabase.insert(directEntitlementLedger).values({
            authorId,
            actionId: 'registration',
            kind: 'grant',
            product: 'legacy_migration',
          });
        }

        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await cancelPrintBeforeDispatch(order, 'Test', 'operator@example.invalid');
          expect(result.request.printingOptions).toMatchObject({
            cancellation: {
              creditsReturned: 0,
              walletCentsReturned: 2700,
            },
          });
        }
        const [legacy] = await mockDatabase.select().from(authorCreditBalances);
        const ledger = await mockDatabase.select().from(creditLedger);
        expect(legacy?.totalCredits).toBe(6);
        expect(ledger).toHaveLength(1);
        expect(await getDirectBalance(authorId)).toMatchObject({
          balanceCents: 2700,
        });
      } finally {
        mockDatabase = previousDatabase;
        await client.end();
      }
    },
  );
});
