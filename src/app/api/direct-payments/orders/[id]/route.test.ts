import { NextRequest } from 'next/server';
import { getCurrentAuthor } from '@/lib/auth';
import { DirectPaymentError } from '@/lib/direct-payments/flags';
import { directOrderNeedsDispatch, getOwnedDirectOrder } from '@/lib/direct-payments/orders';
import { syncDirectStripeOrder } from '@/lib/direct-payments/stripe';
import { readDirectPrintCheckout } from '@/lib/print/direct-checkout';
import { GET, POST } from './route';

jest.mock('@/lib/direct-payments/entitlements', () => ({
  getDirectBalance: async () => ({ balanceCents: 30 }),
}));
jest.mock('@/db', () => ({ db: {} }));
jest.mock('@/db/services/referrals', () => ({}));
jest.mock('@/lib/auth', () => ({ getCurrentAuthor: jest.fn() }));
jest.mock('@/lib/direct-payments/orders', () => ({
  getOwnedDirectOrder: jest.fn(),
  publicDirectOrder: (order: unknown) => order,
  directOrderNeedsDispatch: jest.fn().mockResolvedValue(false),
}));
jest.mock('@/lib/direct-payments/stripe', () => ({ syncDirectStripeOrder: jest.fn() }));
jest.mock('@/lib/print/direct-checkout', () => ({ readDirectPrintCheckout: jest.fn() }));

const origin = new URL(process.env.NEXT_PUBLIC_BASE_URL || 'https://mythoria.test').origin;
const id = '5389a1ea-75bf-47d7-af09-2e88e5dbe486';
const context = { params: Promise.resolve({ id }) };
const order = { id, status: 'pending_payment' } as Awaited<ReturnType<typeof getOwnedDirectOrder>>;
const author = { authorId: 'owner' } as NonNullable<Awaited<ReturnType<typeof getCurrentAuthor>>>;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getCurrentAuthor).mockResolvedValue(author);
  jest.mocked(getOwnedDirectOrder).mockResolvedValue(order);
  jest.mocked(syncDirectStripeOrder).mockResolvedValue({ order, checkoutUrl: null });
});

it('returns a pending dispatch separately from the consumed financial status', async () => {
  const consumed = { ...order, actionId: id, status: 'consumed' } as typeof order;
  jest.mocked(syncDirectStripeOrder).mockResolvedValueOnce({ order: consumed, checkoutUrl: null });
  jest.mocked(directOrderNeedsDispatch).mockResolvedValueOnce(true);

  const response = await GET(new Request(`${origin}/api/direct-payments/orders/${id}`), context);

  expect(directOrderNeedsDispatch).toHaveBeenCalledWith(consumed);
  await expect(response.json()).resolves.toMatchObject({
    balanceCents: 30,
    order: { status: 'consumed', actionId: id, dispatchPending: true },
  });
});

it('reads the pending print ticket state from the owner’s saved order', async () => {
  const consumed = { ...order, actionId: id, product: 'print', status: 'consumed' } as typeof order;
  jest.mocked(syncDirectStripeOrder).mockResolvedValueOnce({ order: consumed, checkoutUrl: null });
  jest
    .mocked(readDirectPrintCheckout)
    .mockReturnValueOnce([{ fulfillment: { status: 'awaiting_ticket' } }] as unknown as ReturnType<
      typeof readDirectPrintCheckout
    >);

  const response = await GET(new Request(`${origin}/api/direct-payments/orders/${id}`), context);

  expect(readDirectPrintCheckout).toHaveBeenCalledWith(expect.anything(), author.authorId, id);
  await expect(response.json()).resolves.toMatchObject({
    order: { status: 'consumed', printTicketPending: true, printOrderAvailable: false },
  });
});

it('allows checkout session creation only on the explicit same-origin resume', async () => {
  const url = `${origin}/api/direct-payments/orders/${id}`;
  const status = await GET(new Request(url), context);
  const resumed = await POST(
    new NextRequest(url, { method: 'POST', headers: { origin } }),
    context,
  );

  expect(status.status).toBe(200);
  expect(resumed.status).toBe(200);
  expect(resumed.headers.get('Cache-Control')).toBe('private, no-store');
  expect(getOwnedDirectOrder).toHaveBeenCalledWith(author.authorId, id);
  expect(syncDirectStripeOrder).toHaveBeenNthCalledWith(1, order, false);
  expect(syncDirectStripeOrder).toHaveBeenNthCalledWith(2, order, true);
});

it('rejects a resume from another origin before loading or syncing the order', async () => {
  const response = await POST(
    new NextRequest(`${origin}/api/direct-payments/orders/${id}`, {
      method: 'POST',
      headers: { origin: 'https://unrelated.test' },
    }),
    context,
  );

  expect(response.status).toBe(403);
  expect(getOwnedDirectOrder).not.toHaveBeenCalled();
  expect(syncDirectStripeOrder).not.toHaveBeenCalled();
});

it('does not resume another purchaser’s order', async () => {
  jest
    .mocked(getOwnedDirectOrder)
    .mockRejectedValue(new DirectPaymentError('direct_order_not_found', 404));
  const response = await POST(
    new NextRequest(`${origin}/api/direct-payments/orders/${id}`, {
      method: 'POST',
      headers: { origin },
    }),
    context,
  );

  expect(response.status).toBe(404);
  expect(syncDirectStripeOrder).not.toHaveBeenCalled();
});
