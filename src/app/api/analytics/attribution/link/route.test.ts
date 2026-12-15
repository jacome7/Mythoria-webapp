import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { analyticsAttributions } from '@/db/schema';
import { POST } from './route';

const mockGetAuthor = jest.fn();
const mockCurrentUser = jest.fn();
const mockConsume = jest.fn();
const mockWhere = jest.fn();
const mockUpdate = jest.fn();
const mockSet = jest.fn();
const mockReturning = jest.fn();
const mockLinkRecipient = jest.fn().mockResolvedValue(undefined);
const reference = '00000000-0000-4000-8000-000000000001';
const otherDevice = '00000000-0000-4000-8000-000000000002';
const secret = 'a'.repeat(43);
const creation = new Date(Date.now() - 3_000);
const consent =
  'mythoria_consent=' +
  encodeURIComponent(
    JSON.stringify({
      version: 3,
      timestamp: Date.now() - 3_000,
      state: { analytics_storage: 'granted' },
    }),
  );

jest.mock('@clerk/nextjs/server', () => ({ currentUser: () => mockCurrentUser() }));
jest.mock('@/lib/auth', () => ({ getCurrentAuthor: () => mockGetAuthor() }));
jest.mock('@/lib/growth/measurement-server', () => ({
  linkGrowthRecipient: (...args: unknown[]) => mockLinkRecipient(...args),
}));
jest.mock('@/lib/analytics/signup-handoff', () => ({
  authEntryCookie: (value: string) => `mythoria_auth_${value}`,
  signupHandoffCookie: (value: string) => `mythoria_signup_${value}`,
  consumeSignupHandoff: (value: unknown) => mockConsume(value),
}));
jest.mock('@/db', () => ({
  db: {
    update: (table: unknown) => {
      mockUpdate(table);
      return {
        set: (values: unknown) => {
          mockSet(values);
          return {
            where: (condition: unknown) => {
              mockWhere(condition);
              return { returning: () => mockReturning() };
            },
          };
        },
      };
    },
  },
}));

function request({
  signup = false,
  bound = false,
  prepared = false,
  receipt = reference,
  granted = true,
} = {}) {
  const binding = bound ? `; mythoria_signup_${reference}=${secret}` : '';
  const preparedBinding = prepared ? `; mythoria_auth_${reference}=${secret}` : '';
  return new NextRequest('https://mythoria.pt/api/analytics/attribution/link', {
    method: 'POST',
    headers: {
      cookie: `${granted ? consent + '; ' : ''}mythoria_attribution=${receipt}${binding}${preparedBinding}`,
      'content-type': 'application/json',
    },
    body: signup ? JSON.stringify({ signupReference: reference }) : undefined,
  });
}

describe('POST /api/analytics/attribution/link', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAuthor.mockResolvedValue({ authorId: 'author-1', clerkUserId: 'clerk-1' });
    mockCurrentUser.mockResolvedValue({ id: 'clerk-1', createdAt: creation.getTime() });
    mockReturning.mockResolvedValue([{ id: reference }]);
    mockConsume.mockResolvedValue('linked');
  });

  it('binds only the current browser receipt when the same account signs in on two devices', async () => {
    const response = await POST(request());
    await expect(response.json()).resolves.toEqual({ linked: true });
    await expect((await POST(request({ receipt: otherDevice }))).json()).resolves.toEqual({
      linked: true,
    });
    expect(mockConsume).not.toHaveBeenCalled();
    expect(mockUpdate.mock.calls).toEqual([[analyticsAttributions], [analyticsAttributions]]);
    expect(mockSet.mock.calls).toEqual([
      [{ authorId: 'author-1', linkedAt: expect.any(Date) }],
      [{ authorId: 'author-1', linkedAt: expect.any(Date) }],
    ]);
    const dialect = new PgDialect();
    expect(dialect.sqlToQuery(mockWhere.mock.calls[0][0]).params).toContain(reference);
    expect(dialect.sqlToQuery(mockWhere.mock.calls[1][0]).params).toContain(otherDevice);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('ignores a receipt without current consent and binds only the receipt on a later grant', async () => {
    await expect((await POST(request({ granted: false }))).json()).resolves.toEqual({
      linked: false,
    });
    expect(mockUpdate).not.toHaveBeenCalled();
    await expect((await POST(request({ receipt: otherDevice }))).json()).resolves.toEqual({
      linked: true,
    });
    expect(mockUpdate.mock.calls).toEqual([[analyticsAttributions]]);
    expect(mockSet).toHaveBeenCalledWith({ authorId: 'author-1', linkedAt: expect.any(Date) });
    expect(new PgDialect().sqlToQuery(mockWhere.mock.calls[0][0]).params).not.toContain(reference);
  });

  it('declines receipts that are no longer available at the time of the atomic update', async () => {
    mockReturning.mockResolvedValue([]);
    await expect((await POST(request())).json()).resolves.toEqual({ linked: false });
    expect(mockUpdate.mock.calls).toEqual([[analyticsAttributions]]);
    const query = new PgDialect().sqlToQuery(mockWhere.mock.calls[0][0]);
    expect(query.sql).toContain('"expires_at" >');
    expect(query.sql).toContain('"revoked_at" is null');
  });

  it('requires the matching HttpOnly binding to consume a signup reference', async () => {
    const response = await POST(request({ signup: true }));
    await expect(response.json()).resolves.toEqual({
      linked: false,
      reason: 'signup_handoff_missing',
    });
    expect(mockConsume).not.toHaveBeenCalled();
  });

  it('passes verified Clerk account creation and the original handoff to the atomic consumer', async () => {
    const response = await POST(request({ signup: true, bound: true }));
    await expect(response.json()).resolves.toEqual({ linked: true });
    expect(mockConsume).toHaveBeenCalledWith(
      expect.objectContaining({
        reference,
        secret,
        authorId: 'author-1',
        clerkUserId: 'clerk-1',
        occurredAt: creation,
      }),
    );
    expect(response.cookies.get(`mythoria_signup_${reference}`)?.maxAge).toBe(0);
    expect(mockLinkRecipient).toHaveBeenCalledWith(reference, 'author-1');
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not use account creation from a different Clerk identity', async () => {
    mockCurrentUser.mockResolvedValue({ id: 'other-user', createdAt: creation.getTime() });
    mockConsume.mockResolvedValue('signup_handoff_invalid');
    const response = await POST(request({ signup: true, bound: true }));
    await expect(response.json()).resolves.toEqual({
      linked: false,
      reason: 'signup_handoff_invalid',
    });
    expect(mockConsume).toHaveBeenCalledWith(expect.objectContaining({ occurredAt: undefined }));
    expect(mockLinkRecipient).not.toHaveBeenCalled();
  });

  it('accepts a browser-bound preparation for an automatic Clerk signup return', async () => {
    const response = await POST(request({ signup: true, prepared: true }));
    await expect(response.json()).resolves.toEqual({ linked: true });
    expect(mockConsume).toHaveBeenCalledWith(
      expect.objectContaining({ reference, secret, occurredAt: creation }),
    );
    expect(response.cookies.get(`mythoria_auth_${reference}`)?.maxAge).toBe(0);
  });

  it('logs a bounded failure if the author lookup throws', async () => {
    mockGetAuthor.mockRejectedValue(new Error('private@example.test'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await POST(request())).status).toBe(500);
      expect(log.mock.calls).toEqual([['[AnalyticsAttributionLink]', { outcome: 'link_failed' }]]);
    } finally {
      log.mockRestore();
    }
  });
});
