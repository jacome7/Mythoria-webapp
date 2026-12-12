/** @jest-environment node */
import {
  printOrderView,
  refreshPrintShipping,
  selectPrintShipping,
  withPrintTicket,
} from '@/lib/print/fulfillment';
import { POST } from './route';

jest.mock('@/db', () => ({ db: {} }));
jest.mock('@/lib/premium-children-book/storage', () => ({}));
jest.mock('@/lib/print/checkout', () => ({}));
jest.mock('@/lib/print/fulfillment', () => ({
  printOrderView: jest.fn(),
  refreshPrintShipping: jest.fn(),
  selectPrintShipping: jest.fn(),
  withPrintTicket: jest.fn(),
}));
jest.mock('@/lib/print/oidc', () => ({ verifyPrintIdentity: jest.fn() }));
jest.mock('@/lib/print/staff-proof', () => ({}));

const actor = { email: 'operator@example.test' };

describe('Lulu shipping commands', () => {
  const printRequestId = '12345678-1234-4234-8234-123456789015';
  const ticketId = '12345678-1234-4234-8234-123456789014';
  const confirmationId = '12345678-1234-4234-8234-123456789013';
  const order = {} as Awaited<ReturnType<typeof withPrintTicket>>;

  async function send(
    operation: 'selectShipping' | 'refreshShipping',
    input: Record<string, unknown>,
  ) {
    return POST(
      new Request('http://localhost/api/internal/print/command', {
        method: 'POST',
        body: JSON.stringify({ actor, operation, input: { printRequestId, ticketId, ...input } }),
      }),
    );
  }

  beforeEach(() => {
    jest.mocked(withPrintTicket).mockResolvedValue(order);
    jest.mocked(selectPrintShipping).mockReset().mockResolvedValue(order);
    jest.mocked(refreshPrintShipping).mockReset().mockResolvedValue(order);
  });

  it.each(['selectShipping', 'refreshShipping'] as const)(
    'requires a quote and proof version for %s',
    async (operation) => {
      const response = await send(operation, { confirmationId, shippingLevel: 'EXPRESS' });
      expect(response.status).toBe(400);
      expect(selectPrintShipping).not.toHaveBeenCalled();
      expect(refreshPrintShipping).not.toHaveBeenCalled();
    },
  );

  it('passes only the selected shipping service and reviewed quote version to WebApp fulfillment', async () => {
    const selection = { confirmationId, proofVersion: 3, shippingLevel: 'EXPRESS' };
    expect((await send('selectShipping', { ...selection, confirmedTotalEur: 1 })).status).toBe(200);
    expect(withPrintTicket).toHaveBeenCalledWith(printRequestId, ticketId);
    expect(selectPrintShipping).toHaveBeenCalledWith(order, selection);
    expect(printOrderView).toHaveBeenCalledWith(order);
  });

  it('refreshes the current quote version for an existing ticket', async () => {
    const version = { confirmationId, proofVersion: 3 };
    expect((await send('refreshShipping', version)).status).toBe(200);
    expect(refreshPrintShipping).toHaveBeenCalledWith(order, version);
  });
});
