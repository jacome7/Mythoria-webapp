/** @jest-environment node */
import { getPurchaserAuthorId } from '@/lib/print/purchaser-auth';
import { requestPrintCancellation } from '@/lib/print/cancellation';
import { PrintError } from '@/lib/print/contracts';
import { POST } from './route';

jest.mock('@/lib/print/purchaser-auth', () => ({ getPurchaserAuthorId: jest.fn() }));
jest.mock('@/lib/print/cancellation', () => ({ requestPrintCancellation: jest.fn() }));

const authorId = 'c40d6e79-cc4a-4165-99d7-ae09ce1650d0';
const id = '32c3cb83-00c2-4933-972b-916ec8065f18';

function request(site = 'same-origin', body = JSON.stringify({ confirm: true })) {
  return POST(
    new Request(`https://mythoria.test/api/print-orders/${id}/request-cancellation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': site },
      body,
    }),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(getPurchaserAuthorId).mockResolvedValue(authorId);
  jest.mocked(requestPrintCancellation).mockResolvedValue({ status: 'cancellation_requested' });
});

it('records a same-origin request for the signed-in purchaser', async () => {
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  await expect(response.json()).resolves.toEqual({ status: 'cancellation_requested' });
  expect(requestPrintCancellation).toHaveBeenCalledWith(authorId, id);
});

it('rejects signed-out, cross-origin and unconfirmed requests before the mutation', async () => {
  jest.mocked(getPurchaserAuthorId).mockResolvedValueOnce(null);
  expect((await request()).status).toBe(401);
  expect((await request('cross-site')).status).toBe(403);
  expect((await request('same-origin', '{}')).status).toBe(400);
  expect(requestPrintCancellation).not.toHaveBeenCalled();
});

it('reports when dispatch has already reserved the order', async () => {
  jest
    .mocked(requestPrintCancellation)
    .mockRejectedValue(
      new PrintError('print_cancellation_unavailable', 'Supplier follow-up required.', 409),
    );
  const response = await request();
  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toEqual({ error: 'print_cancellation_unavailable' });
});
