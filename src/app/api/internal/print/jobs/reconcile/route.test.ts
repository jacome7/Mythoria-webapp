/** @jest-environment node */

import { POST } from './route';
import { ensureConfiguredLuluWebhook } from '@/lib/lulu/client';
import {
  pendingPrintOrders,
  pollLuluCosts,
  pollLuluOrders,
  processPrintProof,
  releaseDueLuluOrders,
} from '@/lib/print/fulfillment';
import { verifyPrintIdentity } from '@/lib/print/oidc';
import { processDuePrintReceipts } from '@/lib/print/order-receipt';

jest.mock('@/lib/lulu/client', () => ({ ensureConfiguredLuluWebhook: jest.fn() }));
jest.mock('@/lib/print/partner-dispatch', () => ({ releaseDuePartners: jest.fn(async () => []) }));
jest.mock('@/lib/print/fulfillment', () => ({
  pendingPrintOrders: jest.fn(),
  pollLuluCosts: jest.fn(),
  pollLuluOrders: jest.fn(),
  processPrintProof: jest.fn(),
  releaseDueLuluOrders: jest.fn(),
}));
jest.mock('@/lib/print/oidc', () => ({ verifyPrintIdentity: jest.fn() }));
jest.mock('@/lib/print/order-receipt', () => ({ processDuePrintReceipts: jest.fn() }));

function request() {
  return new Request('https://mythoria.test/api/internal/print/jobs/reconcile', { method: 'POST' });
}

beforeEach(() => jest.clearAllMocks());

it('does not start any print work without the scheduler identity', async () => {
  jest.mocked(verifyPrintIdentity).mockRejectedValueOnce(new Error('Unauthorized'));
  const response = await POST(request());
  expect(response.status).toBe(401);
  expect(verifyPrintIdentity).toHaveBeenCalledWith(expect.any(Request), 'scheduler');
  expect(processDuePrintReceipts).not.toHaveBeenCalled();
  expect(releaseDueLuluOrders).not.toHaveBeenCalled();
  expect(pendingPrintOrders).not.toHaveBeenCalled();
});

it('scans receipt, release and supplier work and still processes queued proofs', async () => {
  jest.mocked(ensureConfiguredLuluWebhook).mockResolvedValue(null);
  jest.mocked(pendingPrintOrders).mockResolvedValue([{ id: 'proof1' }]);
  jest.mocked(pollLuluOrders).mockResolvedValue([{ status: 'fulfilled', value: undefined }]);
  jest.mocked(pollLuluCosts).mockResolvedValue([]);
  jest.mocked(releaseDueLuluOrders).mockResolvedValue([{ status: 'fulfilled', value: undefined }]);
  jest.mocked(processDuePrintReceipts).mockResolvedValue({ scanned: 3, deferred: 1 });

  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(processPrintProof).toHaveBeenCalledWith('proof1');
  await expect(response.json()).resolves.toEqual({
    webhookEnsured: true,
    vendorOrdersScanned: 1,
    vendorCostsScanned: 0,
    automaticReleasesScanned: 1,
    printReceiptsScanned: 3,
    printReceiptsDeferred: 1,
    scanned: 1,
    processed: 1,
  });
});
