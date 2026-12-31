import { NextRequest, NextResponse } from 'next/server';
import { withPaymentGuard } from './payment-guard';
import { directPaymentLogger, requireDirectAuthor } from './http';
import { requireSameOrigin } from '@/lib/referrals/http';

jest.mock('./http', () => ({
  requireDirectAuthor: jest.fn(),
  directHttpError: () => NextResponse.json({ error: 'auth_required' }, { status: 401 }),
  directPaymentLogger: { info: jest.fn(), warn: jest.fn() },
}));
jest.mock('@/lib/referrals/http', () => ({
  requireSameOrigin: jest.fn(),
  privateJson: (data: unknown, status: number) => NextResponse.json(data, { status }),
}));

const request = new NextRequest('https://example.com/api/direct-payments/quote');
const run = (status: number, error: string) =>
  withPaymentGuard(request, 'quote', async () => NextResponse.json({ error }, { status }));
const ok = jest.fn(async () => NextResponse.json({ ok: true }));
function signIn(authorId: string) {
  jest
    .mocked(requireDirectAuthor)
    .mockResolvedValue({ authorId } as Awaited<ReturnType<typeof requireDirectAuthor>>);
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(1800000000000);
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('limits repeated malformed requests across endpoints, isolates authors and expires', async () => {
  signIn('private-user-id');
  for (let i = 0; i < 8; i++) expect((await run(400, 'invalid_direct_request')).status).toBe(400);
  const res = await withPaymentGuard(request, 'checkout', ok);
  expect(res.status).toBe(429);
  expect(res.headers.get('Retry-After')).toBe('600');
  expect((await run(400, 'quote_required')).status).toBe(429);
  expect(ok).not.toHaveBeenCalled();
  expect(directPaymentLogger.warn).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(jest.mocked(directPaymentLogger.info).mock.calls)).not.toContain(
    'private-user-id',
  );
  signIn('other');
  expect((await withPaymentGuard(request, 'checkout', ok)).status).toBe(200);
  signIn('private-user-id');
  jest.mocked(Date.now).mockReturnValue(Date.now() + 600000);
  expect((await withPaymentGuard(request, 'checkout', ok)).status).toBe(200);
});
it('allows quote conflicts and print corrections while bounding bursts', async () => {
  signIn('valid');
  for (let i = 0; i < 30; i++) {
    expect((await run(409, 'quote_changed')).status).toBe(409);
    expect((await run(400, 'invalid_address')).status).toBe(400);
  }
  expect((await withPaymentGuard(request, 'checkout', ok)).status).toBe(429);
  jest.mocked(Date.now).mockReturnValue(Date.now() + 60000);
  expect((await withPaymentGuard(request, 'checkout', ok)).status).toBe(200);
});
it('requires origin and authentication before touching payment operations', async () => {
  jest.mocked(requireDirectAuthor).mockRejectedValueOnce(new Error());
  expect((await withPaymentGuard(request, 'checkout', ok)).status).toBe(401);
  expect(requireSameOrigin).toHaveBeenCalledWith(request);
  expect(ok).not.toHaveBeenCalled();
});
