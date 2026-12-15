/** @jest-environment node */
const mockAuth = jest.fn();
const mockGetAuthorByClerkId = jest.fn();
const mockSetPublicVisibility = jest.fn();
const mockEnqueueAdConversion = jest.fn();
const mockUpdate = jest.fn(() => mockChain());
const mockWhere = jest.fn();
const mockResults: unknown[] = [];
const mockRequestAnalyticsReceipt = jest.fn();
const mockActiveReceipt = jest.fn();
const mockOutboxValues = jest.fn();

/** Chainable Drizzle stand-in: every builder call returns itself; awaiting yields the next result. */
function mockChain(): unknown {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') {
          const result = mockResults.shift();
          return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject);
        }
        if (prop === 'where') {
          return (...args: unknown[]) => {
            mockWhere(...args);
            return proxy;
          };
        }
        return () => proxy;
      },
    },
  );
  return proxy;
}

const mockDb = {
  select: () => mockChain(),
  insert: () => mockChain(),
  update: mockUpdate,
  transaction: (callback: (tx: object) => unknown) =>
    callback({
      insert: () => ({
        values: (value: unknown) => ({
          onConflictDoNothing: () => mockOutboxValues(value),
        }),
      }),
    }),
};

jest.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth() }));
jest.mock('@/i18n/routing', () => ({
  routing: { defaultLocale: 'en-US' },
  isValidLocale: (locale: string) => locale === 'en-US',
}));
jest.mock('@/db', () => ({
  get db() {
    return mockDb;
  },
}));
jest.mock('@/db/services', () => ({
  authorService: { getAuthorByClerkId: (...args: unknown[]) => mockGetAuthorByClerkId(...args) },
  storyService: { setPublicVisibility: (...args: unknown[]) => mockSetPublicVisibility(...args) },
  PublicStoryValidationError: class extends Error {},
}));
jest.mock('@/lib/openai-ads/outbox', () => ({
  enqueueAdConversion: (...args: unknown[]) => mockEnqueueAdConversion(...args),
}));
jest.mock('@/lib/openai-ads/context', () => ({
  cookiesFromHeaders: () => ({ get: () => undefined }),
}));
jest.mock('@/lib/growth/measurement-server', () => ({
  requestAnalyticsReceipt: () => mockRequestAnalyticsReceipt(),
  activeReceipt: () => mockActiveReceipt(),
  growthOutboxContext: () => ({}),
  hasRecentGrowthGaSession: jest.requireActual('@/lib/growth/measurement-server')
    .hasRecentGrowthGaSession,
}));

import { NextRequest } from 'next/server';
import { analyticsReference } from '@/lib/analytics/reference';
import { PgDialect } from 'drizzle-orm/pg-core';
import { DELETE, GET, PATCH, POST } from './route';

const storyId = '11111111-1111-4111-8111-111111111111';
const shareLinkId = '22222222-2222-4222-8222-222222222222';
const shareSettingsUrl = `https://mythoria.pt/api/stories/${storyId}/share`;
const request = (body: Record<string, unknown>) =>
  new Request(shareSettingsUrl, {
    method: 'POST',
    headers: { 'x-locale': 'en-US' },
    body: JSON.stringify(body),
  });
const params = { params: Promise.resolve({ storyId }) };

describe('sharing analytics', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockResults.length = 0;
    mockAuth.mockResolvedValue({ userId: 'clerk-1' });
    mockGetAuthorByClerkId.mockResolvedValue({ authorId: 'author-1' });
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('publishes the story without enqueuing a share', async () => {
    mockResults.push([{ storyId, authorId: 'author-1', isPublic: false }]);
    mockSetPublicVisibility.mockResolvedValue({ slug: 'my-story' });

    const response = await POST(request({ makePublic: true }), params);

    expect(await response.json()).toMatchObject({ linkType: 'public' });
    expect(mockEnqueueAdConversion).not.toHaveBeenCalled();
    expect(mockOutboxValues).not.toHaveBeenCalled();
  });

  it('creates a private link without enqueuing a share', async () => {
    mockResults.push([{ storyId, authorId: 'author-1', isPublic: false }], [{ id: shareLinkId }]);

    const response = await POST(request({ allowEdit: true }), params);
    const json = await response.json();

    expect(json).toMatchObject({ token: shareLinkId });
    expect(mockEnqueueAdConversion).not.toHaveBeenCalled();
    expect(mockOutboxValues).not.toHaveBeenCalled();
  });

  it('does not enqueue when a story is made private', async () => {
    mockResults.push([{ storyId, authorId: 'author-1', isPublic: true }], undefined);

    const response = await POST(request({ makePublic: false }), params);

    expect(await response.json()).toMatchObject({ linkType: 'private', url: '' });
    expect(mockEnqueueAdConversion).not.toHaveBeenCalled();
  });

  it('enqueues a completed action using an opaque reference and a stable retry key', async () => {
    mockRequestAnalyticsReceipt.mockReturnValue('receipt');
    mockActiveReceipt.mockResolvedValue({
      authorId: 'author-1',
      clientId: '123.456',
      sessionId: Math.floor(Date.now() / 1000),
    });
    mockResults.push([{ authorId: 'author-1' }], [{ id: shareLinkId }]);
    const actionId = '33333333-3333-4333-8333-333333333333';
    const action = new NextRequest(shareSettingsUrl, {
      method: 'PATCH',
      body: JSON.stringify({ actionId, method: 'copy_link', scope: 'private_view' }),
    });

    expect((await PATCH(action, params)).status).toBe(204);
    expect(mockOutboxValues).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: 'share',
        dedupeKey: `growth:share_action:${actionId}`,
        params: {
          method: 'copy_link',
          content_type: 'story',
          item_id: analyticsReference(storyId),
          story_share_method: 'copy_link',
          story_share_scope: 'private_view',
          story_share_item_id: analyticsReference(storyId),
        },
      }),
    );
    expect(JSON.stringify(mockOutboxValues.mock.calls)).not.toContain(shareLinkId);
  });
});

describe('private share link management', () => {
  const dialect = new PgDialect();
  const ownerId = 'owner';
  const editorId = 'editor';

  beforeEach(() => {
    jest.clearAllMocks();
    mockResults.length = 0;
    mockAuth.mockResolvedValue({ userId: 'clerk-1' });
  });

  it('only serves active links to the owner and disallows caching the response', async () => {
    const activeLink = {
      id: shareLinkId,
      storyId,
      accessLevel: 'view',
      expiresAt: '2027-01-30T12:00:00.000Z',
    };
    mockResults.push([{ authorId: ownerId }], [{ storyId, authorId: ownerId }], [activeLink]);

    const response = await GET(new Request(shareSettingsUrl), params);

    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({
      canManagePrivateLinks: true,
      shareLinks: [activeLink],
    });
    const filter = dialect.sqlToQuery(mockWhere.mock.lastCall![0]);
    expect(filter.sql).toMatch(/"share_links"\."revoked" = .*"share_links"\."expires_at" > /);
    expect(filter.params).toEqual([storyId, false, expect.any(String)]);
  });

  it('denies unauthenticated callers and withholds private links from editors', async () => {
    mockAuth.mockResolvedValueOnce({ userId: null });
    const request = new Request(shareSettingsUrl);

    expect((await GET(request, params)).status).toBe(401);

    mockResults.push([{ authorId: editorId }], [{ storyId, authorId: ownerId }]);
    const response = await GET(request, params);

    expect(await response.json()).toMatchObject({
      canManagePrivateLinks: false,
      shareLinks: [],
    });
    expect(mockWhere).toHaveBeenCalledTimes(2);
  });

  it('scopes revocation to the owning author, story, and selected link', async () => {
    mockResults.push([{ authorId: ownerId }], [{ storyId }], []);
    const request = new Request(shareSettingsUrl, {
      method: 'DELETE',
      body: JSON.stringify({ linkId: shareLinkId }),
    });

    const response = await DELETE(request, params);

    expect(await response.json()).toMatchObject({ success: true });
    expect(dialect.sqlToQuery(mockWhere.mock.calls[1][0]).params).toEqual([storyId, ownerId]);
    expect(dialect.sqlToQuery(mockWhere.mock.calls[2][0]).params).toEqual([shareLinkId, storyId]);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('returns 404 without a mutation when the caller does not own the story', async () => {
    mockResults.push([{ authorId: editorId }], []);
    const request = new Request(`${shareSettingsUrl}?linkId=${shareLinkId}`, {
      method: 'DELETE',
    });

    expect((await DELETE(request, params)).status).toBe(404);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('still accepts the existing owner revocation query parameter', async () => {
    mockResults.push([{ authorId: ownerId }], [{ storyId }], []);
    const request = new Request(`${shareSettingsUrl}?linkId=${shareLinkId}`, {
      method: 'DELETE',
    });

    expect((await DELETE(request, params)).status).toBe(200);
    expect(dialect.sqlToQuery(mockWhere.mock.calls[2][0]).params).toEqual([shareLinkId, storyId]);
  });
});
