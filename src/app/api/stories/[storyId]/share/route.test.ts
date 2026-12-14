/** @jest-environment node */
const mockAuth = jest.fn();
const mockGetAuthorByClerkId = jest.fn();
const mockSetPublicVisibility = jest.fn();
const mockEnqueueAdConversion = jest.fn();
const mockUpdate = jest.fn(() => mockChain());
const mockWhere = jest.fn();
const mockResults: unknown[] = [];
const mockAdContext = {
  adConsent: 'denied',
  sourceUrl: 'https://mythoria.pt',
  capturedAt: '2026-11-16T00:00:00.000Z',
};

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

const mockDb = { select: () => mockChain(), insert: () => mockChain(), update: mockUpdate };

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
  resolveAdContextSafely: jest.fn(async () => mockAdContext),
}));

import { analyticsReference } from '@/lib/analytics/reference';
import { PgDialect } from 'drizzle-orm/pg-core';
import { DELETE, GET, POST } from './route';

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

describe('POST /api/stories/[storyId]/share (OpenAI Ads)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockResults.length = 0;
    mockAuth.mockResolvedValue({ userId: 'clerk-1' });
    mockGetAuthorByClerkId.mockResolvedValue({ authorId: 'author-1' });
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('uses one stable public id so repeated public toggles deduplicate', async () => {
    mockResults.push([{ storyId, authorId: 'author-1', isPublic: false }]);
    mockSetPublicVisibility.mockResolvedValue({ slug: 'my-story' });

    const response = await POST(request({ makePublic: true }), params);

    expect(await response.json()).toMatchObject({
      linkType: 'public',
      adEventId: `share_${storyId}_public`,
    });
    expect(mockEnqueueAdConversion).toHaveBeenCalledWith(mockDb, {
      conversion: expect.objectContaining({
        customEventName: 'story_shared',
        eventId: `share_${storyId}_public`,
        data: expect.objectContaining({
          contents: [expect.objectContaining({ id: 'story_share_public' })],
        }),
      }),
      authorId: 'author-1',
      adContext: mockAdContext,
    });
  });

  it('never sends the private share token, only its opaque reference', async () => {
    mockResults.push([{ storyId, authorId: 'author-1', isPublic: false }], [{ id: shareLinkId }]);

    const response = await POST(request({ allowEdit: true }), params);
    const json = await response.json();

    const expectedId = `share_${analyticsReference(shareLinkId)}`;
    expect(json).toMatchObject({ token: shareLinkId, adEventId: expectedId });
    expect(mockEnqueueAdConversion).toHaveBeenCalledWith(
      mockDb,
      expect.objectContaining({
        conversion: expect.objectContaining({ eventId: expectedId }),
      }),
    );
    expect(JSON.stringify(mockEnqueueAdConversion.mock.calls)).not.toContain(shareLinkId);
  });

  it('does not enqueue when a story is made private', async () => {
    mockResults.push([{ storyId, authorId: 'author-1', isPublic: true }], undefined);

    const response = await POST(request({ makePublic: false }), params);

    expect(await response.json()).toMatchObject({ linkType: 'private', url: '' });
    expect(mockEnqueueAdConversion).not.toHaveBeenCalled();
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
