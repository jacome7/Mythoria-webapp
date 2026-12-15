/** @jest-environment node */
import { GET, PATCH } from './route';
import { invitationPreference } from '@/lib/trustpilot/preferences';
let mockUser: string | null;
let mockVerified = false;
jest.mock('@clerk/nextjs/server', () => ({
  auth: async () => ({ userId: mockUser }),
  currentUser: async () => ({
    id: mockUser,
    primaryEmailAddressId: 'main',
    emailAddresses: [
      {
        id: 'main',
        emailAddress: 'owner@fixture.invalid',
        verification: { status: mockVerified ? 'verified' : 'unverified' },
      },
    ],
  }),
}));
jest.mock('@/lib/trustpilot/preferences', () => ({ invitationPreference: jest.fn() }));
jest.mock('@/db/services/referrals', () => ({}));
jest.mock('@/lib/auth', () => ({}));
const origin = new URL(process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000').origin;
const url = origin + '/api/profile/trustpilot';
const change = { granted: true, revision: 'a'.repeat(64) };
const patch = (body: unknown, source = origin) =>
  PATCH(
    new Request(url, { method: 'PATCH', headers: { origin: source }, body: JSON.stringify(body) }),
  );
it('requires an authenticated owner, a same-origin request and a strict boolean', async () => {
  mockUser = null;
  expect((await GET(new Request(url))).status).toBe(401);
  mockUser = 'owner';
  expect((await patch(change, 'https://foreign.invalid')).status).toBe(403);
  expect((await patch({ ...change, authorId: 'other' })).status).toBe(400);
  expect((await patch({ ...change, granted: 'false' })).status).toBe(400);
  expect((await patch(change)).status).toBe(409);
  expect(invitationPreference).not.toHaveBeenCalled();
  mockVerified = true;
  jest
    .mocked(invitationPreference)
    .mockResolvedValue({ status: 200, body: { ...change, available: true } });
  const response = await patch(change);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(invitationPreference).toHaveBeenCalledWith(
    'owner',
    undefined,
    change,
    'owner@fixture.invalid',
  );
});
