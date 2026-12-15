/** @jest-environment node */
import { PrintError } from '@/lib/print/contracts';
import { after } from 'next/server';
import {
  recordPurchaserPrintProofDecision,
  releaseApprovedLuluOrder,
} from '@/lib/print/fulfillment';
import { getPurchaserAuthorId } from '@/lib/print/purchaser-auth';
import { POST } from './route';

jest.mock('next/server', () => ({ after: jest.fn() }));
jest.mock('@/lib/print/partner-dispatch', () => ({ releaseDuePartners: jest.fn(async () => []) }));
jest.mock('@/lib/print/fulfillment', () => ({
  recordPurchaserPrintProofDecision: jest.fn(),
  releaseApprovedLuluOrder: jest.fn(),
}));
jest.mock('@/lib/print/purchaser-auth', () => ({ getPurchaserAuthorId: jest.fn() }));

const id = 'c0ffee12-6847-4064-8e17-d3cd36267952';
const authorId = 'c40d6e79-cc4a-4165-99d7-ae09ce1650d0';
const record = jest.mocked(recordPurchaserPrintProofDecision);
const purchaser = jest.mocked(getPurchaserAuthorId);
const approval = { decision: 'approve', proofVersion: 2, confirm: true };

it('schedules a targeted release check only after approval is recorded', async () => {
  record.mockResolvedValue({ status: 'approved' });
  const response = await decide(approval);
  expect(response.status).toBe(200);
  expect(after).toHaveBeenCalledTimes(1);
  const [task] = jest.mocked(after).mock.calls[0];
  if (typeof task !== 'function') throw new Error('Expected after callback');
  await task();
  expect(releaseApprovedLuluOrder).toHaveBeenCalledWith(id);
});

function decide(body: unknown, headers: HeadersInit = { 'content-type': 'application/json' }) {
  const request = new Request(`https://mythoria.test/api/print-orders/${id}/review`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return POST(request, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  jest.resetAllMocks();
  purchaser.mockResolvedValue(authorId);
});

it('binds deliberate approval to the signed-in purchaser and submitted proof version', async () => {
  record.mockResolvedValue({ status: 'approved' });
  const response = await decide(approval);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  await expect(response.json()).resolves.toEqual({ status: 'approved' });
  expect(record).toHaveBeenCalledWith({
    printRequestId: id,
    authorId,
    proofVersion: 2,
    decision: 'approve',
  });
});

it.each([
  { decision: 'approve', proofVersion: 2 },
  { ...approval, confirm: false },
  { ...approval, proofVersion: '2' },
  { ...approval, authorId: 'provided-by-browser' },
  { decision: 'object', proofVersion: 2, reason: '   ' },
  { decision: 'object', proofVersion: 2, reason: 'a'.repeat(2001) },
])('rejects invalid confirmation or report payloads before mutation', async (body) => {
  expect((await decide(body)).status).toBe(400);
  expect(record).not.toHaveBeenCalled();
});

it('blocks unauthenticated, cross-origin and simple form submissions', async () => {
  purchaser.mockResolvedValueOnce(null);
  expect((await decide(approval)).status).toBe(401);
  expect(
    (await decide(approval, { 'content-type': 'application/json', 'sec-fetch-site': 'same-site' }))
      .status,
  ).toBe(403);
  expect((await decide(approval, { 'content-type': 'text/plain' })).status).toBe(415);
  expect(record).not.toHaveBeenCalled();
});

it('returns generic order unavailability when the signed-in account does not own the purchase', async () => {
  record.mockRejectedValue(new PrintError('print_order_not_found', 'Internal details', 404));
  const response = await decide(approval);
  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toEqual({ error: 'print_order_not_found' });
});

it.each(['held', 'urgent_review', 'stale_version'] as const)(
  'returns a %s report outcome without exposing the problem description',
  async (status) => {
    record.mockResolvedValue({ status });
    const response = await decide({
      decision: 'object',
      proofVersion: 1,
      reason: '  Missing page  ',
    });
    await expect(response.json()).resolves.toEqual({ status });
    expect(record).toHaveBeenCalledWith({
      printRequestId: id,
      authorId,
      decision: 'object',
      proofVersion: 1,
      reason: 'Missing page',
    });
  },
);
