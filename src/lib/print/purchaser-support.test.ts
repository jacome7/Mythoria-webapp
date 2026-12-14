/** @jest-environment node */

import { PgDialect } from 'drizzle-orm/pg-core';
import { db } from '@/db';
import { APP_BASE_URL } from '@/lib/mcp/app-links';
import { getSupportPrintOrder, supportPrintOrderLookupSchema } from './purchaser-orders';

jest.mock('@/db', () => ({ db: { select: jest.fn() } }));

const where = jest.fn();
const limit = jest.fn();
const innerJoin = jest.fn();
const purchaserEmail = 'person@example.test';
const printRequestId = '0123abcd-cade-4123-a567-234567890123';
const ticketId = '12345678-4321-4123-a567-234567890123';
const row = {
  id: printRequestId,
  ticketId,
  storyId: '296d9f63-cb02-4058-939b-39ba79a2e456',
  requestStatus: 'shipped',
  fulfillmentStatus: 'submitted',
  requestedAt: new Date('2026-12-01T10:00:00Z'),
  requestUpdatedAt: new Date('2026-12-02T10:00:00Z'),
  fulfillmentUpdatedAt: new Date('2026-12-03T10:00:00Z'),
  binding: 'hardcover',
  isSquare: false,
  copies: 1,
  held: false,
  orderLocale: 'pt',
  title: 'Private story',
  proofVersion: 3,
  proof: { interior: { bucket: 'private-storage' } },
  proofSentAt: new Date('2026-12-01T16:00:00Z'),
  vendor: {
    id: 'vendor-job-id',
    tracking: ['https://carrier.example.test/parcel/123', 'javascript:alert(1)'],
    lines: [{ tracking_id: 'pack-1', carrier_name: 'Carrier' }],
  },
};

function callLookup(orderReference: string) {
  return getSupportPrintOrder(
    supportPrintOrderLookupSchema.parse({ purchaserEmail, orderReference }),
  );
}

describe('print order support lookup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    limit.mockResolvedValue([]);
    where.mockReturnValue({ limit });
    innerJoin.mockReturnValue({ innerJoin, leftJoin: innerJoin, where });
    // @ts-expect-error Only the relevant parts of the Drizzle query builder are needed.
    jest.mocked(db.select).mockReturnValue({ from: () => ({ innerJoin }) });
  });

  it.each([
    ['0123ABCD', '0123abcd'],
    ['#4321', '4321'],
    [ticketId, ticketId],
    [printRequestId, printRequestId],
  ])('queries exact paid customer ownership for reference %s', async (reference, normalized) => {
    await expect(callLookup(reference)).resolves.toBeNull();
    const filter = new PgDialect().sqlToQuery(where.mock.calls[0][0]);
    const joins = innerJoin.mock.calls.map(([, condition]) =>
      new PgDialect().sqlToQuery(condition),
    );
    expect(joins[1].sql).toContain('"credit_ledger"."idempotency_key"');
    expect(joins[1].params).toContain('printOrder');
    expect(filter.sql).toContain('lower(trim("print_fulfillments"."email_variables"->>\'email\'))');
    expect(filter.sql).toContain("not in ('staff_proof', 'admin_order')");
    expect(filter.params).toEqual(expect.arrayContaining([purchaserEmail, normalized]));
    expect(limit).toHaveBeenCalledWith(2);
  });

  it('fails closed for multiple matching purchaser orders', async () => {
    limit.mockResolvedValue([row, { ...row, ticketId: printRequestId }]);
    await expect(callLookup('#4321')).resolves.toBeNull();
  });

  it('reports the current proof state and tracking without customer or supplier internals', async () => {
    limit.mockResolvedValue([row]);
    await expect(callLookup('0123ABCD')).resolves.toEqual({
      printRequestId,
      ticketId,
      orderNumber: '0123ABCD',
      deliveryPriority: 'normal',
      fasterDeliveryCredits: 0,
      orderUrl: `${APP_BASE_URL}/pt-PT/print-orders/${printRequestId}`,
      product: 'a5',
      binding: 'hardcover',
      copies: 1,
      status: 'shipped',
      requestedAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-03T10:00:00.000Z',
      proof: { version: 3, state: 'unavailable', sentAt: '2026-12-01T16:00:00.000Z' },
      tracking: [
        { carrier: 'Carrier', number: 'pack-1', url: null },
        { carrier: null, number: null, url: 'https://carrier.example.test/parcel/123' },
      ],
    });
  });
});
