import { NextRequest } from 'next/server';
import { POST } from './route';

const mockSession = jest.fn();
const mockAuth = jest.fn();
const mockUser = jest.fn();
const mockRecord = jest.fn();
const reference = '00000000-0000-4000-8000-000000000001';
const secret = 'a'.repeat(43);
const now = Date.now();
const consent = encodeURIComponent(
  JSON.stringify({ version: 3, timestamp: now - 60_000, state: { analytics_storage: 'granted' } }),
);

jest.mock('@clerk/nextjs/server', () => ({
  auth: () => mockAuth(),
  clerkClient: async () => ({ sessions: { getSession: mockSession } }),
  currentUser: () => mockUser(),
}));
jest.mock('@/db', () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ authorId: 'author' }] }) }),
    }),
  },
}));
jest.mock('@/lib/analytics/signup-handoff', () => ({
  authEntryCookie: (value: string) => `mythoria_auth_${value}`,
  recordReturningLogin: (value: unknown) => mockRecord(value),
}));

function request({ grant = true, bound = true, site = 'same-origin' } = {}) {
  return new NextRequest('https://mythoria.pt/api/analytics/attribution/login', {
    method: 'POST',
    headers: {
      'sec-fetch-site': site,
      cookie: `mythoria_attribution=${reference}${grant ? `; mythoria_consent=${consent}` : ''}${bound ? `; mythoria_auth_${reference}=${secret}` : ''}`,
    },
    body: JSON.stringify({ reference, sessionId: 'untrusted' }),
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  mockAuth.mockResolvedValue({ userId: 'clerk-user', sessionId: 'current-session' });
  mockSession.mockResolvedValue({
    id: 'current-session',
    userId: 'clerk-user',
    status: 'active',
    createdAt: now - 1_000,
  });
  mockUser.mockResolvedValue({ id: 'clerk-user', createdAt: now - 120_000 });
  mockRecord.mockResolvedValue(true);
});

it('uses the verified Clerk session and returns a bounded result', async () => {
  const result = await POST(request());
  await expect(result.json()).resolves.toEqual({ recorded: true });
  expect(result.cookies.get(`mythoria_auth_${reference}`)?.maxAge).toBe(0);
  expect(mockSession).toHaveBeenCalledWith('current-session');
  expect(mockRecord).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'current-session',
      sessionCreatedAt: new Date(now - 1_000),
      accountCreatedAt: new Date(now - 120_000),
      attributionId: reference,
      reference,
      secret,
    }),
  );
});

it.each([{ grant: false }, { bound: false }, { site: 'cross-site' }])(
  'does not track an ineligible request %j',
  async (options) => {
    await expect((await POST(request(options))).json()).resolves.toEqual({ recorded: false });
    expect(mockAuth).not.toHaveBeenCalled();
    expect(mockRecord).not.toHaveBeenCalled();
  },
);

it('does not record a mismatched or impersonated session', async () => {
  mockSession.mockResolvedValueOnce({
    id: 'other-session',
    userId: 'clerk-user',
    status: 'active',
  });
  await expect((await POST(request())).json()).resolves.toEqual({ recorded: false });
  mockAuth.mockResolvedValueOnce({
    userId: 'clerk-user',
    sessionId: 'current-session',
    actor: { sub: 'staff' },
  });
  await expect((await POST(request())).json()).resolves.toEqual({ recorded: false });
  expect(mockRecord).not.toHaveBeenCalled();
});
