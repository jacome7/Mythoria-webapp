import type { FiscalDocument } from '@/db/schema';

import {
  canDownloadFiscalPdf,
  flagFiscalRefund,
  recordSettledFiscalRefund,
} from './fiscal-refunds';

const orderId = 'ada1b2ea-13ae-4cc7-92ec-d8fb9fa502e9';
const documentId = 'c0abd98b-a936-4dbc-bbcf-a4baab0d75c3';
const refund = { orderId, chargeId: 'ch_test', amountRefundedCents: 150 };

function document(overrides: Partial<FiscalDocument> = {}) {
  return {
    id: documentId,
    orderId,
    status: 'pending',
    recoveryState: null,
    docNum: null,
    ...overrides,
  } as FiscalDocument;
}

function transaction(...selectResults: unknown[][]) {
  const select = jest.fn();
  for (const result of selectResults) {
    select.mockReturnValueOnce({
      from: () => ({ where: () => ({ limit: () => result, for: () => result }) }),
    });
  }
  const values = jest.fn();
  const set = jest.fn().mockImplementation((update) => ({
    where: () => ({ returning: () => [document(update)] }),
  }));
  const tx = {
    select,
    insert: () => ({ values }),
    update: () => ({ set }),
  };
  return { tx: tx as unknown as Parameters<typeof recordSettledFiscalRefund>[0], values, set };
}

describe('settled fiscal refunds', () => {
  it('records a refund even when the invoice worker has not created a document', async () => {
    const { tx, values, set } = transaction([{ amount: 500 }], [], []);
    await recordSettledFiscalRefund(tx, refund);
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        fiscalDocumentId: null,
        orderId,
        eventType: 'stripe_refund_settled',
        responsePayload: {
          provider: 'stripe',
          chargeId: refund.chargeId,
          amountRefundedCents: refund.amountRefundedCents,
        },
      }),
    );
    expect(set).not.toHaveBeenCalled();
  });

  it('holds an in-progress invoice that has not sent the remote insert', async () => {
    const { tx, set } = transaction([]);
    await flagFiscalRefund(tx, document({ status: 'issuing' }), false);
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'credit_note_required',
        lastError: expect.stringContaining('before invoice issuance'),
        nextRetryAt: null,
      }),
    );
  });

  it('preserves the issuing fence once a remote insert is journaled', async () => {
    const { tx, set } = transaction([{ id: 'insert-event' }]);
    const issuing = document({ status: 'issuing' });
    await expect(flagFiscalRefund(tx, issuing, false)).resolves.toBe(issuing);
    expect(set).not.toHaveBeenCalled();
  });

  it('leaves a numbered invoice retryable until PDF and reporting work completes', async () => {
    const failed = document({ status: 'failed', docNum: '123', nextRetryAt: new Date() });
    const { tx, set } = transaction();
    await expect(flagFiscalRefund(tx, failed, true)).resolves.toBe(failed);
    expect(set).not.toHaveBeenCalled();
  });

  it('flags an ambiguous insert for reconciliation without disabling its recovery state', async () => {
    const { tx, set } = transaction([{ id: 'insert-event' }]);
    await flagFiscalRefund(tx, document({ status: 'failed' }), false);
    expect(set).toHaveBeenCalledWith({
      lastError: expect.stringContaining('insert outcome was unknown'),
      updatedAt: expect.any(Date),
    });
  });

  it('flags an issued invoice for manual correction and keeps its PDF accessible', async () => {
    const { tx, values, set } = transaction(
      [{ amount: 500 }],
      [],
      [document({ status: 'issued', docNum: '123' })],
      [{ id: 'insert-event' }],
    );
    await recordSettledFiscalRefund(tx, refund);
    expect(values).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({
      status: 'credit_note_required',
      lastError: expect.stringContaining('issue the appropriate credit note manually'),
      nextRetryAt: null,
      updatedAt: expect.any(Date),
    });
    expect(canDownloadFiscalPdf('credit_note_required')).toBe(true);
  });

  it('leaves a completed correction alone on duplicate or stale refund delivery', async () => {
    const { tx, values, set } = transaction(
      [{ amount: 500 }],
      [{ id: 'matching-event' }],
      [document({ status: 'credit_note_issued', docNum: '123' })],
    );
    await recordSettledFiscalRefund(tx, refund);
    expect(values).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
});
