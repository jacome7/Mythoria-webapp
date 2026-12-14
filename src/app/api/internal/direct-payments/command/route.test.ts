/** @jest-environment node */
import { POST } from './route';

const mockQuery = jest.fn();

jest.mock('@/db', () => {
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/pg-proxy')>('drizzle-orm/pg-proxy');
  return { db: drizzle((query, params, method) => mockQuery(query, params, method)) };
});
jest.mock('@/lib/print/oidc', () => ({ verifyPrintIdentity: jest.fn() }));
jest.mock('@/lib/direct-payments/stripe', () => ({}));
jest.mock('@/lib/direct-edit-jobs', () => ({}));

beforeEach(() => mockQuery.mockReset());

it('reports pending and refundable amounts separately from completed refunds', async () => {
  const date = '2026-12-14T00:00:00.000Z';
  // The Drizzle proxy returns each row in the order of the overview selection.
  const order = [
    'order-id',
    'author-id',
    'audiobook',
    null,
    null,
    null,
    null,
    0,
    null,
    300,
    0,
    300,
    'ready',
  ];
  mockQuery.mockResolvedValue({
    rows: [
      [...order, 0, 300, date, 'pi_test', date],
      [...order, 50, 100, date, 'pi_test', date],
      [...order, 0, 0, null, null, date],
    ],
  });

  const response = await POST(
    new Request('http://localhost/api/internal/direct-payments/command', {
      method: 'POST',
      body: JSON.stringify({ operation: 'overview' }),
    }),
  );

  expect(response.status).toBe(200);
  expect(mockQuery).toHaveBeenCalledWith(
    expect.stringContaining('"direct_order_refunds"."order_id" = "direct_orders"."id"'),
    ['pending', 'requires_action', 'release', 0, 100],
    'all',
  );
  const { orders } = await response.json();
  expect(orders).toMatchObject([
    { refundedCents: 0, pendingRefundCents: 300, refundableCents: 0 },
    { refundedCents: 50, pendingRefundCents: 100, refundableCents: 150 },
    { refundedCents: 0, pendingRefundCents: 0, refundableCents: 0 },
  ]);
  expect(orders[0]).not.toHaveProperty('paymentIntentId');
});

it('reports posted wallet releases and balance conversions separately from settled Stripe refunds', async () => {
  const date = '2026-12-14T00:00:00.000Z';
  const base = ['author-id', 'text_edits', null, null, null, null];
  const amounts = [250, 100, 150, 'refunded'];
  mockQuery.mockResolvedValue({
    rows: [
      ['split', ...base, 0, 100, ...amounts, 150, 0, date, 'pi_split', date],
      ['used', ...base, 0, null, ...amounts, 150, 0, date, 'pi_used', date],
      ['converted', ...base, 150, 100, ...amounts, 0, 0, date, 'pi_converted', date],
    ],
  });

  const response = await POST(
    new Request('http://localhost/api/internal/direct-payments/command', {
      method: 'POST',
      body: JSON.stringify({ operation: 'overview' }),
    }),
  );

  expect(response.status).toBe(200);
  const [[query]] = mockQuery.mock.calls;
  expect(query).toContain('"wallet_release"."author_id" = "direct_orders"."author_id"');
  expect(query).toContain('"wallet_release"."order_id" = "direct_orders"."id"');
  expect(query).toContain(
    '"wallet_release"."idempotency_key" = \'release:\' || "direct_orders"."id"::text',
  );
  const { orders } = await response.json();
  expect(orders).toMatchObject([
    { id: 'split', refundedCents: 150, convertedCents: 0, walletReturnedCents: 100 },
    { id: 'used', refundedCents: 150, convertedCents: 0, walletReturnedCents: 0 },
    { id: 'converted', refundedCents: 0, convertedCents: 150, walletReturnedCents: 250 },
  ]);
});
