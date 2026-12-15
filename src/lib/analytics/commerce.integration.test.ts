/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { authors, analyticsOutbox, analyticsAttributions, paymentOrders } from '@/db/schema';
import {
  buildCheckoutAnalyticsOutboxEntry,
  buildPurchaseAnalyticsOutboxEntry,
} from '@/db/services/payment';
import { deliverAnalytics } from './outbox';

let mockDatabase: ReturnType<typeof drizzle>;
jest.mock('@/db', () => ({
  get db() {
    return mockDatabase;
  },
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
            stripe: { amountTotal: 500, totalDetails: { amount_tax: 28, amount_shipping: 0 } },
            analytics: {
              analytics_storage: 'granted',
              consent_version: 3,
              consent_granted_at: grant.toISOString(),
              captured_at: now.toISOString(),
              engagement_time_msec: 1,
              client_id: clientId,
              session_id: sessionId,
              attribution_id: receipt.attributionId,
              latest_campaign: {
                campaign_source: 'google',
                campaign_medium: 'cpc',
                campaign_name: 'romance',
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
      const entries = [
        buildCheckoutAnalyticsOutboxEntry(order, now)!,
        buildPurchaseAnalyticsOutboxEntry(order)!,
      ].map((entry) => ({ ...entry, availableAt: now }));
      for (let i = 0; i < 2; i++)
        await mockDatabase.insert(analyticsOutbox).values(entries).onConflictDoNothing();
      await mockDatabase
        .update(analyticsAttributions)
        .set({ sessionId: sessionId + 1, latestAttributionAt: new Date() })
        .where(eq(analyticsAttributions.attributionId, receipt.attributionId));
      const hits: unknown[] = [];
      global.fetch = jest.fn(async (url, options) => {
        if (!String(url).includes('/debug/')) hits.push(JSON.parse(String(options?.body)));
        return Response.json({ validationMessages: [] });
      }) as typeof fetch;
      await deliverAnalytics();
      await deliverAnalytics();
      expect(hits).toHaveLength(2);
      expect(hits).toContainEqual(
        expect.objectContaining({
          client_id: clientId,
          events: [
            {
              name: 'purchase',
              params: expect.objectContaining({
                transaction_id: orderId,
                session_id: sessionId,
                campaign_name: 'romance',
                value: 4.72,
                tax: 0.28,
              }),
            },
          ],
        }),
      );
    },
  );
});
