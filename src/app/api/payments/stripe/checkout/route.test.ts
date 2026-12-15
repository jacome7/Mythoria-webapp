/** @jest-environment node */
import { NextRequest } from 'next/server';

const mockCreateCheckout = jest.fn();
const mockResolveEvidence = jest.fn();
const mockSnapshot = jest.fn();
const mockResolveAdContext = jest.fn();

jest.mock('@/db/services', () => ({
  paymentService: {
    getCreditPackage: async () => ({ id: 1, credits: 100, price: 9.99 }),
    createStripeCheckoutSession: (...args: unknown[]) => mockCreateCheckout(...args),
  },
}));
jest.mock('@/db/services/payment', () => ({
  snapshotOrderAnalytics: (...args: unknown[]) => mockSnapshot(...args),
}));
jest.mock('@/lib/auth', () => ({
  getCurrentAuthor: async () => ({
    authorId: 'author-1',
    email: 'a@example.com',
    displayName: 'A',
  }),
}));
jest.mock('@/lib/referrals/http', () => ({
  linkReferralFromRequest: jest.fn(),
  referralHttpError: jest.fn(),
}));
jest.mock('@/lib/referrals/policy', () => ({ ReferralError: class extends Error {} }));
jest.mock('@/lib/analytics/server-context', () => ({
  resolveServerAnalyticsContext: (...args: unknown[]) => mockResolveEvidence(...args),
}));
jest.mock('@/lib/email-campaign-attribution', () => ({
  readEmailCampaignAttribution: () => undefined,
}));
jest.mock('@/lib/openai-ads/context', () => ({
  resolveAdContextSafely: (...args: unknown[]) => mockResolveAdContext(...args),
}));

import { POST } from './route';

const adContext = { adConsent: 'granted', oppref: 'opp-1' };
const createResult = {
  order: { orderId: 'order-1', amount: 999, currency: 'EUR', creditBundle: { credits: 100 } },
  checkoutSession: { id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' },
  ecommerce: { currency: 'EUR', value: 9.99, items: [] },
};
const request = () =>
  new NextRequest('https://mythoria.pt/api/payments/stripe/checkout', {
    method: 'POST',
    body: JSON.stringify({
      checkoutAttemptId: '33333333-3333-4333-8333-333333333333',
      creditPackages: [{ packageId: 1, quantity: 1 }],
      locale: 'en-US',
    }),
  });

beforeEach(() => {
  jest.resetAllMocks();
  mockCreateCheckout.mockResolvedValue(createResult);
  mockResolveEvidence.mockResolvedValue({});
  mockResolveAdContext.mockResolvedValue(adContext);
});

it('takes the frozen checkout evidence into billing without inviting a browser conversion', async () => {
  const analyticsSnapshot = { attribution_id: 'receipt-1', ad_user_data: 'granted' };
  mockSnapshot.mockReturnValue(analyticsSnapshot);
  const response = await POST(request());
  const json = await response.json();
  expect(json).toMatchObject({
    success: true,
    orderId: 'order-1',
    checkoutUrl: createResult.checkoutSession.url,
  });
  expect(json).not.toHaveProperty('adEventId');
  expect(mockCreateCheckout).toHaveBeenCalledWith(
    expect.objectContaining({ analyticsSnapshot, adContext }),
  );
  expect(mockResolveAdContext).toHaveBeenCalledWith(
    expect.not.objectContaining({ authorId: expect.anything() }),
  );
});

it.each([false, true])(
  'returns the checkout when optional measurement is unavailable (error=%s)',
  async (throws) => {
    if (throws) mockResolveEvidence.mockRejectedValue(new Error('analytics unavailable'));
    expect((await POST(request())).status).toBe(200);
    expect(mockCreateCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        analyticsSnapshot: undefined,
        analyticsSuppression: 'consent_missing',
      }),
    );
    expect(mockResolveAdContext).not.toHaveBeenCalled();
  },
);

it('does not request advertising data for an analytics-only grant', async () => {
  mockSnapshot.mockReturnValue({ ad_user_data: 'denied' });
  expect((await POST(request())).status).toBe(200);
  expect(mockResolveAdContext).not.toHaveBeenCalled();
});

it('reports when Stripe returns no checkout URL', async () => {
  mockCreateCheckout.mockResolvedValue({
    ...createResult,
    checkoutSession: { id: 'cs_1', url: null },
  });
  expect((await POST(request())).status).toBe(502);
});
