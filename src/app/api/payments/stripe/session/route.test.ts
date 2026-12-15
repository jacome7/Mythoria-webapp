/** @jest-environment node */
import { NextRequest } from 'next/server';

const mockGetOrder = jest.fn();
const mockPurchasePayload = jest.fn();

jest.mock('@/db/services', () => ({
  paymentService: {
    getOrderForAuthorByStripeSessionId: (...args: unknown[]) => mockGetOrder(...args),
  },
  fiscalDocumentService: { getByOrderId: jest.fn(async () => null) },
}));
jest.mock('@/db/services/payment', () => ({
  buildPaymentOrderPurchasePayload: (...args: unknown[]) => mockPurchasePayload(...args),
}));
jest.mock('@/lib/auth', () => ({ getCurrentAuthor: async () => ({ authorId: 'author-1' }) }));

import { GET } from './route';

const order = (status: string) => ({
  orderId: 'order-1',
  status,
  amount: 900,
  currency: 'eur',
  provider: 'stripe',
  creditBundle: { credits: 10, price: 9 },
  metadata: null,
});
const request = () =>
  new NextRequest('https://mythoria.pt/api/payments/stripe/session?sessionId=cs_1');

beforeEach(() => jest.resetAllMocks());

it('returns an owner-scoped completed order without a browser Ad conversion', async () => {
  mockGetOrder.mockResolvedValue(order('completed'));
  mockPurchasePayload.mockReturnValue({ transaction_id: 'order-1' });
  const response = await GET(request());
  const json = await response.json();
  expect(response.status).toBe(200);
  expect(mockGetOrder).toHaveBeenCalledWith('author-1', 'cs_1');
  expect(json).toMatchObject({ ecommerce: { transaction_id: 'order-1' }, status: 'completed' });
  expect(json).not.toHaveProperty('adConversion');
});

it('returns order status without an ecommerce payload for a pending order or missing tax evidence', async () => {
  mockGetOrder.mockResolvedValue(order('pending'));
  expect(await (await GET(request())).json()).not.toHaveProperty('ecommerce');
  expect(mockPurchasePayload).not.toHaveBeenCalled();
  mockGetOrder.mockResolvedValue(order('completed'));
  const json = await (await GET(request())).json();
  expect(json).toMatchObject({ success: true, status: 'completed' });
  expect(json).not.toHaveProperty('ecommerce');
});
