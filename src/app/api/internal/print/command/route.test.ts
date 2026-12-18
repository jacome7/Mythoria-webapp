/** @jest-environment node */
import {
  forceAcceptLayout,
  printOrderView,
  recheckLayout,
  withPrintTicket,
} from '@/lib/print/fulfillment';
import { sendPrinter } from '@/lib/print/partner-dispatch';
import { createAdminPrintOrder } from '@/lib/print/staff-proof';
import { POST } from './route';

jest.mock('@/db', () => ({ db: {} }));
jest.mock('@/lib/premium-children-book/storage', () => ({}));
jest.mock('@/lib/print/checkout', () => ({}));
jest.mock('@/lib/print/fulfillment', () => ({
  forceAcceptLayout: jest.fn(),
  printOrderView: jest.fn().mockResolvedValue({}),
  recheckLayout: jest.fn(),
  withPrintTicket: jest.fn(),
}));
jest.mock('@/lib/print/partner-dispatch', () => ({ sendPrinter: jest.fn() }));
jest.mock('@/lib/print/oidc', () => ({ verifyPrintIdentity: jest.fn() }));
jest.mock('@/lib/print/staff-proof', () => ({ createAdminPrintOrder: jest.fn() }));

const actor = { email: 'operator@example.test' };
const input = {
  storyId: '12345678-1234-4234-8234-123456789012',
  bookFormat: 'standard_a5',
  binding: 'paperback',
  copies: 1,
  orderKind: 'admin_order',
  provider: 'manual',
  shippingAddress: {
    name: 'Print Recipient',
    street1: 'Example Street 1',
    city: 'Lisbon',
    postcode: '1000-000',
    country_code: 'PT',
    phone_number: '+351210000000',
    email: 'recipient@example.test',
  },
};

function createOrder(operation: string, intentId?: string) {
  return POST(
    new Request('http://localhost/api/internal/print/command', {
      method: 'POST',
      body: JSON.stringify({ actor, operation, input: { ...input, intentId } }),
    }),
  );
}

beforeEach(() => {
  jest.mocked(createAdminPrintOrder).mockReset().mockResolvedValue({
    ticketId: '12345678-1234-4234-8234-123456789014',
    printRequestId: '12345678-1234-4234-8234-123456789015',
  });
});

it.each([undefined, 'invalid'])('requires a UUID intent for V2 creation (%s)', async (intentId) => {
  const response = await createOrder('createAdminOrderV2', intentId);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: { code: 'invalid_print_command' } });
  expect(createAdminPrintOrder).not.toHaveBeenCalled();
});

it('passes the V2 intent to order creation', async () => {
  const intentId = '12345678-1234-4234-8234-123456789013';
  expect((await createOrder('createAdminOrderV2', intentId)).status).toBe(200);
  expect(createAdminPrintOrder).toHaveBeenCalledWith({ ...input, intentId }, actor.email);
});

it('preserves creation for the original command without an intent', async () => {
  expect((await createOrder('createAdminOrder')).status).toBe(200);
  expect(createAdminPrintOrder).toHaveBeenCalledWith(input, actor.email);
});

it('returns a conflict to the original client when it cannot show a potential match', async () => {
  jest
    .mocked(createAdminPrintOrder)
    .mockResolvedValueOnce({ status: 'possible_match', matches: [] });
  const response = await createOrder('createAdminOrder');
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: 'print_order_match' } });
});

describe('saved proof manuscript recheck', () => {
  const order = {} as Awaited<ReturnType<typeof withPrintTicket>>;
  const ids = {
    printRequestId: '12345678-1234-4234-8234-123456789015',
    ticketId: '12345678-1234-4234-8234-123456789014',
  };
  const expected = { proofVersion: 1, proofIdentity: 'a'.repeat(64) };

  it('rechecks the version and identity for the linked ticket and Admin actor', async () => {
    jest.mocked(withPrintTicket).mockResolvedValueOnce(order);
    jest.mocked(recheckLayout).mockResolvedValueOnce(order);
    const response = await POST(
      new Request('http://localhost/api/internal/print/command', {
        method: 'POST',
        body: JSON.stringify({ actor, operation: 'recheckLayout', input: { ...ids, ...expected } }),
      }),
    );
    expect(response.status).toBe(200);
    expect(withPrintTicket).toHaveBeenCalledWith(ids.printRequestId, ids.ticketId);
    expect(recheckLayout).toHaveBeenCalledWith(order, expected, actor.email);
    expect(printOrderView).toHaveBeenCalledWith(order);
  });
});

describe('forced layout acceptance', () => {
  const order = {} as Awaited<ReturnType<typeof withPrintTicket>>;
  const ids = {
    printRequestId: '12345678-1234-4234-8234-123456789015',
    ticketId: '12345678-1234-4234-8234-123456789014',
  };
  const expected = { proofVersion: 1, proofIdentity: 'a'.repeat(64) };
  const confirmation = {
    justification: 'Verified all text against the manuscript.',
    visualReviewConfirmed: true,
  };

  function send(overrides: Record<string, unknown> = {}) {
    return POST(
      new Request('http://localhost/api/internal/print/command', {
        method: 'POST',
        body: JSON.stringify({
          actor,
          operation: 'forceAcceptLayout',
          input: { ...ids, ...expected, ...confirmation, ...overrides },
        }),
      }),
    );
  }

  beforeEach(() => {
    jest.mocked(withPrintTicket).mockResolvedValue(order);
    jest.mocked(forceAcceptLayout).mockReset().mockResolvedValue(order);
  });

  it('passes the normalized private justification and exact proof identity for the linked Admin ticket', async () => {
    expect(
      (await send({ justification: `  ${confirmation.justification}  `, actor: 'forged' })).status,
    ).toBe(200);
    expect(withPrintTicket).toHaveBeenCalledWith(ids.printRequestId, ids.ticketId);
    expect(forceAcceptLayout).toHaveBeenCalledWith(order, expected, actor.email, confirmation);
    expect(printOrderView).toHaveBeenCalledWith(order);
  });

  it.each([
    { justification: undefined },
    { justification: '   ' },
    { justification: 'x'.repeat(1001) },
    { visualReviewConfirmed: undefined },
    { visualReviewConfirmed: false },
    { proofVersion: 0 },
    { proofIdentity: undefined },
    { proofIdentity: 'unverified' },
  ])('rejects invalid confirmation or proof identity (%#)', async (change) => {
    const response = await send(change);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_print_command' } });
    expect(forceAcceptLayout).not.toHaveBeenCalled();
  });
});

describe('manual printer send', () => {
  const order = {} as Awaited<ReturnType<typeof withPrintTicket>>;
  const draft = { subject: 'Print order', bodyText: 'Please print.', proofVersion: 1 };
  const previewId = 'a'.repeat(64);

  function send(input: Record<string, unknown> = {}) {
    return POST(
      new Request('http://localhost/api/internal/print/command', {
        method: 'POST',
        body: JSON.stringify({
          actor,
          operation: 'sendPrinter',
          input: {
            printRequestId: '12345678-1234-4234-8234-123456789015',
            ticketId: '12345678-1234-4234-8234-123456789014',
            ...draft,
            previewId,
            checkedInbox: true,
            ...input,
          },
        }),
      }),
    );
  }

  beforeEach(() => {
    jest.mocked(withPrintTicket).mockResolvedValue(order);
    jest.mocked(sendPrinter).mockReset().mockResolvedValue(order);
  });

  it('passes the normalized urgent reason with the authenticated Admin actor', async () => {
    expect(
      (await send({ urgentReason: '  This has a fixed delivery deadline.  ', actor: 'forged' }))
        .status,
    ).toBe(200);
    expect(sendPrinter).toHaveBeenCalledWith(order, draft, {
      previewId,
      checkedInbox: true,
      actor: actor.email,
      urgentReason: 'This has a fixed delivery deadline.',
    });
    expect(printOrderView).toHaveBeenCalledWith(order);
  });

  it('passes the selected delivery method and preserves the complete edited body', async () => {
    const bodyText = '  Bom dia,\n\nObrigado,\n';
    expect((await send({ bodyText, deliveryMethod: 'pickup' })).status).toBe(200);
    expect(sendPrinter).toHaveBeenCalledWith(
      order,
      { ...draft, bodyText, deliveryMethod: 'pickup' },
      expect.objectContaining({ previewId, checkedInbox: true }),
    );
  });

  it.each([
    { urgentReason: '  too short  ' },
    { urgentReason: 'a'.repeat(501) },
    { urgentReason: null },
    { urgentReason: 'This has a fixed delivery deadline.', checkedInbox: false },
  ])('rejects invalid confirmation %#', async (input) => {
    expect((await send(input)).status).toBe(400);
    expect(sendPrinter).not.toHaveBeenCalled();
  });
});
