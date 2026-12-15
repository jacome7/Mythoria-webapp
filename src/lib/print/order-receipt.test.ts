/** @jest-environment node */
import { printEmailPaymentAmounts, sendDuePrintReceipt } from './order-receipt';

const mockUpdate = jest.fn();
const mockSelect = jest.fn();
jest.mock('@/db', () => ({ db: { update: () => mockUpdate(), select: () => mockSelect() } }));
jest.mock('@/config/environment', () => ({
  getEnvironmentConfig: () => ({
    notification: { engineUrl: 'https://notification.test', apiKey: 'fixture' },
  }),
}));

const policy = { provider: 'lulu', automaticFulfillment: true, proofReviewHours: 36 };
const variables = {
  email: 'purchaser@example.com',
  name: 'Bea',
  language: 'pt-PT',
  OrderNumber: 'ABCD1234',
  storyTitle: 'A praia',
  numberOfCopies: 1,
  CreditCost: 24,
  line1: 'Private street',
};
const originalFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = mockFetch;
  mockUpdate.mockReturnValueOnce({
    set: () => ({ where: () => ({ returning: async () => [{ variables }] }) }),
  });
  mockUpdate.mockReturnValueOnce({ set: () => ({ where: async () => [] }) });
  mockSelect.mockReturnValue({
    from: () => ({ where: async () => [{ options: { receiptPolicy: policy } }] }),
  });
});
afterEach(() => {
  global.fetch = originalFetch;
});

it('only forwards a recorded Christmas deadline for a paid order', () => {
  const amount = { CreditCost: 0, PaidAmountCents: 2700 };
  expect(printEmailPaymentAmounts({ christmasDeliveryBy: '2026-12-24' }, amount)).toEqual({
    PaidAmountCents: 2700,
    ChristmasDeliveryBy: '2026-12-24',
  });
  expect(printEmailPaymentAmounts({}, amount).ChristmasDeliveryBy).toBeUndefined();
  expect(
    printEmailPaymentAmounts({ christmasDeliveryBy: '2027-12-24' }, amount).ChristmasDeliveryBy,
  ).toBeUndefined();
});

it('sends the saved purchaser receipt and completes it only on a confirmed send', async () => {
  mockFetch.mockResolvedValue(Response.json({ success: true, data: { deliveryStatus: 'sent' } }));
  await sendDuePrintReceipt('print-id');
  const [url, options] = mockFetch.mock.calls[0];
  expect(url.pathname).toBe('/email/print-order-received');
  expect(JSON.parse(options.body)).toEqual({
    printRequestId: 'print-id',
    ...policy,
    deliveryPriority: 'normal',
    fasterDeliveryCredits: 0,
    recipient: { email: variables.email, name: variables.name, language: variables.language },
    variables: {
      OrderNumber: variables.OrderNumber,
      storyTitle: variables.storyTitle,
      numberOfCopies: 1,
      CreditCost: 24,
    },
  });
  expect(mockUpdate).toHaveBeenCalledTimes(2);
});

it('sends the terminal cancellation notice with only the purchaser identity and order reference', async () => {
  mockSelect.mockReturnValue({
    from: () => ({
      where: async () => [
        {
          options: {
            cancellation: {
              at: '2026-12-14T12:00:00.000Z',
              actor: 'operator@example.test',
              reason: 'private note',
              creditsReturned: 27,
              walletCentsReturned: 0,
              notifyPurchaser: true,
            },
          },
        },
      ],
    }),
  });
  mockFetch.mockResolvedValue(Response.json({ success: true, data: { deliveryStatus: 'sent' } }));
  await sendDuePrintReceipt('print-id');
  const [url, options] = mockFetch.mock.calls[0];
  expect(url.pathname).toBe('/email/print-order-cancelled');
  expect(JSON.parse(options.body)).toEqual({
    printRequestId: 'print-id',
    recipient: { email: variables.email, name: variables.name, language: variables.language },
  });
  expect(mockUpdate).toHaveBeenCalledTimes(2);
});

it.each([200, 202, 503])(
  'retains the retry when delivery is unconfirmed (HTTP %i)',
  async (status) => {
    mockFetch.mockResolvedValue(
      Response.json({ success: false, data: { deliveryStatus: 'pending' } }, { status }),
    );
    await expect(sendDuePrintReceipt('print-id')).rejects.toThrow(
      'print_receipt_delivery_unconfirmed',
    );
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  },
);

it('backs off after provider retries are exhausted', async () => {
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const before = Date.now();
  mockFetch.mockResolvedValue(
    Response.json({ data: { deliveryStatus: 'failed', retryExhausted: true } }, { status: 503 }),
  );
  const setNextAttempt = jest.fn((_values: { receiptNextAttemptAt: Date }) => ({
    where: async () => [],
  }));
  mockUpdate
    .mockReset()
    .mockReturnValueOnce({
      set: () => ({ where: () => ({ returning: async () => [{ variables }] }) }),
    })
    .mockReturnValueOnce({ set: setNextAttempt });
  try {
    await sendDuePrintReceipt('print-id');
    expect(setNextAttempt.mock.calls[0][0].receiptNextAttemptAt.getTime()).toBeGreaterThanOrEqual(
      before + 24 * 60 * 60_000,
    );
    expect(warning).toHaveBeenCalled();
  } finally {
    warning.mockRestore();
  }
});

it('skips email when another worker owns the receipt or it was already sent', async () => {
  mockUpdate
    .mockReset()
    .mockReturnValueOnce({ set: () => ({ where: () => ({ returning: async () => [] }) }) });
  await sendDuePrintReceipt('print-id');
  expect(mockFetch).not.toHaveBeenCalled();
});
