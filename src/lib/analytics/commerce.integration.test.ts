/** @jest-environment node */
import { NextRequest } from 'next/server';
import { POST as capture } from '@/app/api/analytics/attribution/route';
import { resolveServerAnalyticsContext } from './server-context';
jest.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: null }) }));
import type Stripe from 'stripe';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import {
  authors,
  stories,
  qualifiedShareOpens,
  creditLedger,
  directOrders,
  directWallets,
  directWalletLedger,
  analyticsOutbox,
  analyticsAttributions,
  paymentOrders,
  fiscalDocuments,
} from '@/db/schema';
import {
  paymentService,
  settledStripeRefundEvidence,
  buildCheckoutAnalyticsOutboxEntry,
  buildPurchaseAnalyticsOutboxEntry,
} from '@/db/services/payment';
import {
  beginSignupHandoff,
  activateSignupHandoff,
  consumeSignupHandoff,
  recordReturningLogin,
} from './signup-handoff';
import { deliverAnalytics } from './outbox';
import { signUpOutboxEntry } from './signup';

let mockDatabase: ReturnType<typeof drizzle>;
jest.mock('@/db', () => ({
  get db() {
    return mockDatabase;
  },
}));
jest.mock('@/lib/notifications/client', () => ({
  notificationClient: {
    sendCreditsAddedNotification: jest.fn().mockResolvedValue({ success: true }),
  },
}));
jest.mock('@/db/services/fiscal-documents', () => ({
  fiscalDocumentService: { issueForCompletedStripeOrder: jest.fn() },
}));
jest.mock('@/lib/pubsub', () => ({ publishStoryRequest: jest.fn() }));
const target = process.env.MARKETING_TEST_DATABASE_URL;
(target ? describe : describe.skip)('isolated commerce delivery', () => {
  let pool: Pool;
  const previous = process.env;
  const fetchBefore = global.fetch;
  beforeAll(async () => {
    const url = new URL(target!);
    if (
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/marketing_test' ||
      !url.port ||
      url.port === '5432' ||
      url.search
    )
      throw Error('Dedicated loopback database required');
    pool = new Pool({ connectionString: url.href });
    mockDatabase = drizzle(pool);
    process.env = {
      ...previous,
      DIRECT_PAYMENTS_ENABLED: 'false',
      GROWTH_MEASUREMENT_V2_ENABLED: 'true',
      NEXT_PUBLIC_BASE_URL: 'http://localhost:3998',
      NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN: 'http://localhost:3998',
      ANALYTICS_DELIVERY_TARGET: 'audit',
      NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID: 'G-TEST123',
      ANALYTICS_AUDIT_API_SECRET: 'fixture',
    };
  });
  afterAll(async () => {
    global.fetch = fetchBefore;
    process.env = previous;
    await pool?.end();
  });
  it('uses one receipt across concurrent retries, upgrades and stale empty captures', async () => {
    const key = randomUUID();
    const grant = Date.now() - 10000;
    const consent = {
      analyticsStorage: 'granted',
      adUserData: 'denied',
      adPersonalization: 'denied',
    };
    const context = {
      clientId: '123.456',
      sessionId: Math.floor(grant / 1000),
      consent,
      engagementTimeMsec: 100,
    };
    const post = (analyticsContext?: typeof context, timestamp = grant) =>
      capture(
        new NextRequest('https://mythoria.pt/api/analytics/attribution', {
          method: 'POST',
          headers: {
            'x-receipt-retry': key,
            cookie:
              'mythoria_consent=' +
              encodeURIComponent(
                JSON.stringify({ version: 3, timestamp, state: { analytics_storage: 'granted' } }),
              ),
          },
          body: JSON.stringify({ analyticsContext }),
        }),
      );
    const responses = await Promise.all([post(), post(), post(), post()]);
    const ids = responses.map((response) => response.cookies.get('mythoria_attribution')?.value);
    expect(ids[0]).toBeDefined();
    expect(new Set(ids)).toHaveProperty('size', 1);
    const id = ids[0]!;
    expect((await post(context)).cookies.get('mythoria_attribution')?.value).toBe(id);
    await post();
    const rows = await mockDatabase
      .select()
      .from(analyticsAttributions)
      .where(eq(analyticsAttributions.attributionId, id));
    expect(rows).toMatchObject([{ clientId: context.clientId, sessionId: context.sessionId }]);
    expect((await post(undefined, grant + 1)).cookies.get('mythoria_attribution')?.value).not.toBe(
      id,
    );
    await mockDatabase
      .update(analyticsAttributions)
      .set({ revokedAt: new Date() })
      .where(eq(analyticsAttributions.attributionId, id));
    expect((await post(context)).status).toBe(202);
  });

  it.each([
    'story_generation_completed',
    'print_order_requested',
    'self_print_completed',
    'audiobook_generation_completed',
  ])('sends the original %s pair after a session change', async (eventName) => {
    const authorId = randomUUID();
    const grant = new Date(Date.now() - 10000);
    const sessionId = Math.floor(grant.getTime() / 1000);
    const clientId = '123.456';
    const consent = {
      analyticsStorage: 'granted',
      adUserData: 'denied',
      adPersonalization: 'denied',
    } as const;
    await mockDatabase.insert(authors).values({
      authorId,
      displayName: 'Fixture',
      email: authorId + '@example.invalid',
      clerkUserId: authorId,
    });
    const [receipt] = await mockDatabase
      .insert(analyticsAttributions)
      .values({
        authorId,
        clientId,
        sessionId,
        consent,
        consentVersion: 3,
        consentChoiceAt: grant,
        createdAt: grant,
        expiresAt: new Date(Date.now() + 3600000),
        engagementTimeMsec: 100,
      })
      .returning();
    const attributionId = receipt.attributionId;
    const resolved = await resolveServerAnalyticsContext({
      authorId,
      attributionId,
      browserContext: { clientId, sessionId, consent },
      storedConsentValue: JSON.stringify({
        version: 3,
        timestamp: grant.getTime(),
        state: { analytics_storage: 'granted' },
      }),
    });
    expect(resolved.consent?.actionGrantMs).toBe(grant.getTime());
    await mockDatabase.insert(analyticsOutbox).values({
      dedupeKey: randomUUID(),
      eventName,
      authorId,
      attributionId,
      clientId,
      sessionId,
      consent: resolved.context!.consent,
      engagementTimeMsec: 100,
      availableAt: grant,
      params: { action_type: 'ebook' },
      occurredAt: new Date(),
    });
    await mockDatabase
      .update(analyticsAttributions)
      .set({ clientId: '999.888', sessionId: sessionId + 1, latestAttributionAt: new Date() })
      .where(eq(analyticsAttributions.attributionId, attributionId));
    const hits: unknown[] = [];
    global.fetch = jest.fn(async (url, options) => {
      if (!String(url).includes('/debug/')) hits.push(JSON.parse(String(options?.body)));
      return Response.json({ validationMessages: [] });
    }) as typeof fetch;
    // An event tied to another grant must stay suppressed even with the same owner.
    await mockDatabase.insert(analyticsOutbox).values({
      dedupeKey: randomUUID(),
      eventName,
      authorId,
      attributionId,
      clientId,
      sessionId,
      consent: { ...consent, actionGrantMs: grant.getTime() - 1 },
      engagementTimeMsec: 100,
      availableAt: grant,
      params: { action_type: 'ebook' },
      occurredAt: new Date(),
    });
    await deliverAnalytics();
    await deliverAnalytics();
    expect(hits).toMatchObject([
      { client_id: clientId, events: [{ name: eventName, params: { session_id: sessionId } }] },
    ]);
    expect(JSON.stringify(hits)).not.toContain('actionGrantMs');
  });

  async function qualify(authorId: string, receiptId: string, openedAt: Date) {
    const owner = randomUUID();
    await mockDatabase.insert(authors).values({
      authorId: owner,
      displayName: 'Fixture',
      email: owner + '@example.invalid',
      clerkUserId: owner,
    });
    const [story] = await mockDatabase
      .insert(stories)
      .values({ authorId: owner, title: 'Private fixture title' })
      .returning();
    await mockDatabase.insert(qualifiedShareOpens).values({
      authorId,
      receiptId,
      storyId: story.storyId,
      openedAt,
      method: 'copy_link',
      scope: 'public',
    });
  }
  it('settles a historical Stripe session into euros exactly once without an analytics receipt', async () => {
    const authorId = randomUUID();
    await mockDatabase.insert(authors).values({
      authorId,
      displayName: 'Fixture',
      email: authorId + '@example.invalid',
      clerkUserId: authorId,
    });
    const [order] = await mockDatabase
      .insert(paymentOrders)
      .values({
        authorId,
        provider: 'stripe',
        amount: 250,
        currency: 'EUR',
        creditBundle: { credits: 25, price: 2.5 },
        metadata: { stripe: { amountTotal: 250, paymentStatus: 'paid' } },
      })
      .returning();
    await paymentService.completeOrder(order, { source: 'stripe' });
    await paymentService.completeOrder(order, { source: 'stripe' });
    // Both handlers loaded the pending row before another worker committed the capture.
    const stale = jest.spyOn(paymentService, 'getOrderByStripeSessionId').mockResolvedValue(order);
    try {
      const session = { id: 'cs_test', payment_status: 'unpaid' } as Stripe.Checkout.Session;
      await paymentService.handleStripeCheckoutExpired(session);
      await paymentService.handleStripeCheckoutFailed(
        session,
        'checkout.session.async_payment_failed',
      );
    } finally {
      stale.mockRestore();
    }
    expect(
      await mockDatabase
        .select()
        .from(paymentOrders)
        .where(eq(paymentOrders.orderId, order.orderId)),
    ).toMatchObject([{ status: 'completed', metadata: { stripe: { paymentStatus: 'paid' } } }]);
    expect(
      await mockDatabase.select().from(creditLedger).where(eq(creditLedger.authorId, authorId)),
    ).toHaveLength(0);
    expect(
      await mockDatabase
        .select()
        .from(directWalletLedger)
        .where(eq(directWalletLedger.authorId, authorId)),
    ).toMatchObject([{ amountCents: 2500, idempotencyKey: 'legacy-payment:' + order.orderId }]);
    expect(
      await mockDatabase
        .select()
        .from(analyticsOutbox)
        .where(eq(analyticsOutbox.authorId, authorId)),
    ).toHaveLength(0);
  });

  it.each([true, false])(
    'keeps the original approved campaign and session through retries, direct=%s',
    async (direct) => {
      const authorId = randomUUID(),
        orderId = randomUUID(),
        clientId = '123.456',
        sessionId = Math.floor(Date.now() / 1000) - 10;
      const grant = new Date(Date.now() - 10000);
      const consent = {
        analyticsStorage: 'granted',
        adUserData: 'denied',
        adPersonalization: 'denied',
      } as const;
      await mockDatabase.insert(authors).values({
        authorId,
        displayName: 'Fixture',
        email: authorId + '@example.invalid',
        clerkUserId: authorId,
      });
      const [receipt] = await mockDatabase
        .insert(analyticsAttributions)
        .values({
          authorId,
          clientId,
          sessionId,
          consent,
          consentChoiceAt: grant,
          consentVersion: 3,
          createdAt: grant,
          expiresAt: new Date(Date.now() + 3600000),
        })
        .returning();
      await qualify(authorId, receipt.attributionId, grant);
      const now = new Date();
      const [order] = await mockDatabase
        .insert(paymentOrders)
        .values({
          authorId,
          orderId,
          provider: 'stripe',
          amount: 500,
          currency: 'EUR',
          status: 'completed',
          completedAt: now,
          creditBundle: direct ? { directProduct: 'ebook' } : { credits: 50, price: 5 },
          metadata: {
            stripe: {
              amountTotal: 500,
              totalDetails: { amount_tax: direct ? 28 : 0, amount_shipping: 0 },
            },
            analytics: {
              analytics_storage: 'granted',
              consent_version: 3,
              consent_granted_at: grant.toISOString(),
              captured_at: now.toISOString(),
              engagement_time_msec: 1,
              client_id: clientId,
              session_id: sessionId,
              attribution_id: receipt.attributionId,
              first_campaign: {
                campaign_source: 'google',
                campaign_medium: 'cpc',
                campaign_name: 'SEA_PT_LivrosPersonalizados_Search_NonBrand_202607',
              },
              primary_intent: 'kids',
              latest_campaign: {
                campaign_source: direct ? 'google' : 'chatgpt',
                campaign_medium: 'cpc',
                campaign_name: direct
                  ? 'SEA_PT_LivrosPersonalizados_Search_NonBrand_202607'
                  : 'personalized_books',
              },
            },
            orderTotals: {
              totalCredits: 50,
              totalAmount: 5,
              itemsBreakdown: [
                {
                  packageId: 1,
                  packageKey: 'starter',
                  quantity: 1,
                  credits: 50,
                  unitPrice: 5,
                  totalPrice: 5,
                },
              ],
            },
          },
        })
        .returning();
      if (!direct) {
        const expiredId = 'cs_test_' + randomUUID();
        await mockDatabase.insert(paymentOrders).values({
          authorId,
          amount: 500,
          provider: 'stripe',
          currency: 'EUR',
          creditBundle: order.creditBundle,
          providerOrderId: expiredId,
        });
        await paymentService.handleStripeCheckoutExpired({
          id: expiredId,
          payment_status: 'unpaid',
        } as Stripe.Checkout.Session);
        expect((await paymentService.getOrderByStripeSessionId(expiredId)).status).toBe('expired');
        const sessionId = 'cs_test_' + randomUUID();
        const [pending] = await mockDatabase
          .update(paymentOrders)
          .set({ providerOrderId: sessionId, status: 'pending', completedAt: null })
          .where(eq(paymentOrders.orderId, orderId))
          .returning();
        await Promise.all(
          [1, 2].map(() => paymentService.completeOrder(pending, { source: 'stripe' })),
        );
        for (let i = 0; i < 2; i++)
          expect(
            (await paymentService.getOrderForAuthorByStripeSessionId(authorId, sessionId))?.status,
          ).toBe('completed');
        expect(
          await mockDatabase.select().from(creditLedger).where(eq(creditLedger.authorId, authorId)),
        ).toHaveLength(0);
        expect(
          await mockDatabase
            .select()
            .from(directWallets)
            .where(eq(directWallets.authorId, authorId)),
        ).toMatchObject([{ balanceCents: 5000 }]);
        expect(
          await mockDatabase
            .select()
            .from(analyticsOutbox)
            .where(eq(analyticsOutbox.authorId, authorId)),
        ).toMatchObject([{ dedupeKey: 'purchase:' + orderId }]);
      }
      // The worker compares against the application clock. PostgreSQL's clock may be ahead.
      await mockDatabase
        .update(analyticsOutbox)
        .set({ availableAt: now })
        .where(eq(analyticsOutbox.dedupeKey, 'purchase:' + orderId));
      const entries = [
        buildCheckoutAnalyticsOutboxEntry(order, now)!,
        ...(direct ? [buildPurchaseAnalyticsOutboxEntry(order)!] : []),
      ].map((entry) => ({ ...entry, availableAt: now }));
      for (let i = 0; i < 2; i++)
        await mockDatabase.insert(analyticsOutbox).values(entries).onConflictDoNothing();
      await mockDatabase
        .update(analyticsAttributions)
        .set({ sessionId: sessionId + 1, latestAttributionAt: new Date() })
        .where(eq(analyticsAttributions.attributionId, receipt.attributionId));
      if (direct) {
        await mockDatabase.insert(directOrders).values({
          id: orderId,
          authorId,
          requestKey: randomUUID(),
          product: 'ebook',
          requestHash: 'fixture',
          status: 'ready',
          priceCents: 500,
          walletCents: 0,
          stripeCents: 500,
          paymentOrderId: orderId,
        });
        const resolve = () =>
          resolveServerAnalyticsContext({
            directOrderId: orderId,
            authorId,
            attributionId: receipt.attributionId,
            browserContext: { clientId: '999.888', sessionId: sessionId + 1, consent },
            storedConsentValue: JSON.stringify({
              version: 3,
              timestamp: grant.getTime(),
              state: { analytics_storage: 'granted' },
            }),
          });
        expect((await resolve()).context).toMatchObject({ clientId, sessionId });
      }
      const hits: unknown[] = [];
      global.fetch = jest.fn(async (url, options) => {
        if (!String(url).includes('/debug/')) hits.push(JSON.parse(String(options?.body)));
        return Response.json({ validationMessages: [] });
      }) as typeof fetch;
      const firstDrain = await deliverAnalytics();
      if (!direct) {
        expect(firstDrain).toMatchObject({ deferred: 1, delivered: 1 });
        expect(hits).toHaveLength(1);
        await mockDatabase.insert(fiscalDocuments).values({
          authorId,
          orderId,
          docType: 'FR',
          docNum: orderId,
          customerMode: 'final_consumer',
          status: 'issued',
          issuedAt: new Date(),
          grossTotal: '5.00',
          netTotal: '4.72',
          taxTotal: '0.28',
        });
        await mockDatabase
          .update(analyticsOutbox)
          .set({ availableAt: now })
          .where(eq(analyticsOutbox.dedupeKey, 'purchase:' + orderId));
      }
      await deliverAnalytics();
      await deliverAnalytics();
      expect(hits).toHaveLength(2);
      expect(JSON.stringify(hits)).not.toContain('"discount"');
      if (!direct) {
        const charge = { id: 'ch_test', amount: 500, currency: 'eur' } as Stripe.Charge;
        const refund = (amount: number) =>
          settledStripeRefundEvidence(order, charge, {
            charge: charge.id,
            id: 're_' + orderId.replaceAll('-', '') + amount,
            amount,
            currency: 'eur',
            status: 'succeeded',
            created: Math.floor(Date.now() / 1000),
          } as Stripe.Refund)!.analytics!;
        const partial = refund(100);
        await mockDatabase.insert(analyticsOutbox).values({ ...partial, availableAt: now });
        expect(await deliverAnalytics()).toMatchObject({ skipped: 1 });
        expect(hits).toHaveLength(2);
        // A separate full-refund scenario uses the original reconciled purchase.
        await mockDatabase.insert(analyticsOutbox).values({ ...refund(500), availableAt: now });
        expect(await deliverAnalytics()).toMatchObject({ delivered: 1 });
        expect(hits[2]).toMatchObject({
          events: [{ name: 'refund', params: { value: 4.72, tax: 0.28, transaction_id: orderId } }],
        });
        expect(JSON.stringify(hits)).not.toMatch(/awaiting_invoice|refund_cents|example.invalid/);
      }
      expect(hits).toContainEqual(
        expect.objectContaining({
          client_id: clientId,
          events: [
            {
              name: 'purchase',
              params: expect.objectContaining({
                transaction_id: orderId,
                session_id: sessionId,
                campaign_name: direct
                  ? 'SEA_PT_LivrosPersonalizados_Search_NonBrand_202607'
                  : 'personalized_books',
                campaign_source: direct ? 'google' : 'chatgpt',
                primary_intent: 'kids',
                story_share_attribution: 'within_30d',
                value: 4.72,
                tax: 0.28,
              }),
            },
          ],
        }),
      );
    },
  );
  it.each([
    ['direct', 'google', 'SEA_PT_LivrosPersonalizados_Search_NonBrand_202607'],
    ['switch', 'chatgpt', 'personalized_books'],
    ['login', 'google', 'brand_search'],
    ['withdrawn', 'chatgpt', 'personalized_books'],
  ])('delivers only the eligible original session for %s', async (flow, source, campaign) => {
    const authorId = randomUUID();
    const clerkUserId = 'user_' + randomUUID();
    const grant = new Date(Date.now() - 10000);
    const clientId = '456.123';
    const sessionId = Math.floor(grant.getTime() / 1000);
    const evidence = { consentVersion: 3, consentChoiceAt: grant };
    const landing = '/pt-PT/campaign/personalized-books';
    const [receipt] = await mockDatabase
      .insert(analyticsAttributions)
      .values({
        ...evidence,
        clientId,
        sessionId,
        createdAt: grant,
        expiresAt: new Date(Date.now() + 3600000),
        firstLandingPath: landing,
        utmSource: source,
        utmMedium: 'cpc',
        utmCampaign: campaign,
        consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
      })
      .returning();
    const { attributionId } = receipt;
    const prepare = {
      ...evidence,
      attributionId,
      occurredAt: new Date(Date.now() - 1000),
      analyticsContext: { clientId, sessionId },
      prepareSignIn: flow !== 'direct',
      retryKey: randomUUID(),
    };
    const [handoff, retry] = await Promise.all([
      beginSignupHandoff(prepare),
      beginSignupHandoff(prepare),
    ]);
    expect(retry).toEqual(handoff);
    expect(handoff).toBeDefined();
    const binding = { ...evidence, ...handoff!, attributionId, now: new Date() };
    const entries = () =>
      mockDatabase
        .select()
        .from(analyticsOutbox)
        .where(eq(analyticsOutbox.attributionId, attributionId));
    expect(await entries()).toHaveLength(0);
    await mockDatabase.insert(authors).values({
      authorId,
      clerkUserId,
      email: authorId + '@example.invalid',
      displayName: 'Fixture',
    });
    if (flow === 'login') {
      const login = {
        ...binding,
        authorId,
        accountCreatedAt: grant,
        sessionId: 'sess_' + randomUUID(),
        sessionCreatedAt: binding.now,
      };
      await Promise.all([recordReturningLogin(login), recordReturningLogin(login)]);
      expect(await entries()).toMatchObject([{ eventName: 'login' }]);
    } else {
      await Promise.all([activateSignupHandoff(binding), activateSignupHandoff(binding)]);
      // The Clerk webhook can arrive first. A late browser return still owns the
      // original session even beyond the former five-minute cutoff.
      const signup = { ...binding, authorId, clerkUserId, occurredAt: binding.now };
      if (flow === 'switch') {
        await mockDatabase.insert(analyticsOutbox).values({
          ...signUpOutboxEntry(clerkUserId, binding.now),
          authorId,
        });
        signup.now = new Date(binding.now.getTime() + 12 * 60_000);
        await mockDatabase
          .update(analyticsAttributions)
          .set({ clientId: '999.888', sessionId: sessionId + 1, utmCampaign: 'romance' })
          .where(eq(analyticsAttributions.attributionId, attributionId));
      }
      expect(await consumeSignupHandoff(signup)).toBe('linked');
      expect(await consumeSignupHandoff(signup)).toBe('linked');
      expect(await entries()).toHaveLength(2);
    }
    await mockDatabase
      .update(analyticsOutbox)
      .set({ availableAt: binding.now })
      .where(eq(analyticsOutbox.attributionId, attributionId));
    if (flow === 'direct' || flow === 'switch')
      await qualify(
        authorId,
        attributionId,
        flow === 'direct' ? grant : new Date(Date.now() + 10000),
      );
    await mockDatabase
      .update(analyticsAttributions)
      .set({
        sessionId: sessionId + 1,
        utmCampaign: 'romance',
        ...(flow === 'withdrawn' && { revokedAt: new Date() }),
      })
      .where(eq(analyticsAttributions.attributionId, attributionId));
    const hits: unknown[] = [];
    global.fetch = jest.fn(async (url, options) => {
      if (!String(url).includes('/debug/')) hits.push(JSON.parse(String(options?.body)));
      return Response.json({ validationMessages: [] });
    }) as typeof fetch;
    await deliverAnalytics();
    await deliverAnalytics();
    expect(hits).toHaveLength(flow === 'withdrawn' ? 0 : flow === 'login' ? 1 : 2);
    for (const hit of hits) expect(hit).toMatchObject({ client_id: clientId });
    if (flow === 'withdrawn') return;
    expect(JSON.stringify(hits)).not.toContain(handoff!.reference);
    expect(JSON.stringify(hits).includes('within_30d')).toBe(flow === 'direct');
    expect(JSON.stringify(hits)).not.toContain('Private fixture title');
    expect(JSON.stringify(hits)).not.toMatch(
      /consent_choice_at|consent_version|sess_|example.invalid|redirect_url/,
    );
    if (flow === 'login')
      expect(hits[0]).toMatchObject({
        events: [{ name: 'login', params: { method: 'unknown', session_id: sessionId } }],
      });
    else
      expect(hits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            events: [
              {
                name: 'sign_up_started',
                params: expect.objectContaining({ session_id: sessionId }),
              },
            ],
          }),
          expect.objectContaining({
            events: [
              {
                name: 'sign_up',
                params: expect.objectContaining({
                  session_id: sessionId,
                  landing_path: landing,
                  campaign_source: source,
                  campaign_name: campaign,
                }),
              },
            ],
          }),
        ]),
      );
  });
});
