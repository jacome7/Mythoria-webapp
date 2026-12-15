/** @jest-environment node */
import { NextRequest } from 'next/server';
import { PgDialect } from 'drizzle-orm/pg-core';
import { analyticsReference } from '@/lib/analytics/reference';
import { readerLinkReference } from '@/lib/analytics/story-share-link';
import { premiumBookType } from '@/lib/premium-children-book/contract';
import { POST } from './route';

const mockWhere = jest.fn();
const mockTransaction = jest.fn();
const mockGetCurrentAuthor = jest.fn();
const mockRequestAnalyticsReceipt = jest.fn();
const mockActiveReceipt = jest.fn();
const mockInsert = jest.fn();
const mockFindAuthor = jest.fn();
const mockUpdate = jest.fn();
const mockOpened = jest.fn();

jest.mock('@/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({ leftJoin: () => ({ where: mockWhere }) }),
        where: mockWhere,
      }),
    }),
    transaction: (callback: (...args: unknown[]) => unknown) => mockTransaction(callback),
  },
}));
jest.mock('@clerk/nextjs/server', () => ({ auth: () => mockGetCurrentAuthor() }));
jest.mock('@/db/services', () => ({
  authorService: { getAuthorByClerkId: () => mockFindAuthor() },
}));
jest.mock('@/lib/growth/measurement-server', () => ({
  requestAnalyticsReceipt: () => mockRequestAnalyticsReceipt(),
  activeReceipt: () => mockActiveReceipt(),
  growthOutboxContext: () => ({}),
  hasRecentGrowthGaSession: jest.requireActual('@/lib/growth/measurement-server')
    .hasRecentGrowthGaSession,
}));

const shareToken = '00000000-0000-4000-8000-000000000001';
const storyId = '00000000-0000-4000-8000-000000000002';
const receiptId = '00000000-0000-4000-8000-000000000003';
const readerId = '00000000-0000-4000-8000-000000000004';
const publishedPremium = {
  linkId: shareToken,
  id: storyId,
  owner: 'owner',
  status: 'published',
  features: {
    premiumBook: {
      type: premiumBookType,
      version: 1,
      state: 'published',
      revision: '00000000-0000-4000-8000-000000000005',
      manifest: { key: 'manifest.json', generation: '1', sha256: 'a'.repeat(64), bytes: 1 },
    },
  },
  collaboratorId: null,
};

function open(
  scope: 'public' | 'private_view' | 'private_edit' = 'private_view',
  token?: string,
  evidence: Record<string, unknown> = {
    event: 'qualified',
    interaction: 'page_turn',
    visibleMsec: 10_000,
    reader: { premium: true },
  },
) {
  return POST(
    new NextRequest('https://mythoria.pt/api/analytics/qualified-share', {
      method: 'POST',
      headers: {
        'user-agent': 'Mozilla/5.0',
        cookie: `mythoria_reader_link=${token ?? readerLinkReference(storyId, shareToken)}`,
      },
      body: JSON.stringify({
        ...evidence,
        ...(scope === 'public' ? { slug: 'premium-book' } : { storyId }),
        campaign: {
          utm_source: 'copy_link',
          utm_medium: 'referral',
          utm_campaign: 'story_share',
          utm_id: analyticsReference(storyId),
          utm_content: scope,
        },
      }),
    }),
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequestAnalyticsReceipt.mockReturnValue(receiptId);
  mockOpened.mockResolvedValue([{ openId: 'open', openedAt: new Date() }]);
  mockActiveReceipt.mockResolvedValue({
    authorId: readerId,
    attributionId: receiptId,
    clientId: '123.456',
    sessionId: Math.floor(Date.now() / 1000),
    consent: { analyticsStorage: 'granted' },
  });
  mockGetCurrentAuthor.mockResolvedValue({ userId: 'clerk-reader' });
  mockFindAuthor.mockResolvedValue({ authorId: readerId });
  mockWhere.mockReset().mockResolvedValue([publishedPremium]);
  mockTransaction.mockImplementation((callback) =>
    callback({
      execute: jest.fn(),
      update: () => ({ set: (fields: unknown) => ({ where: () => mockUpdate(fields) }) }),
      insert: () => ({
        values: (values: unknown) => {
          mockInsert(values);
          return {
            onConflictDoNothing: () => ({
              returning: () => mockOpened(),
            }),
          };
        },
      }),
    }),
  );
});

it('records a linked premium view without adding a collaborator', async () => {
  expect((await open()).status).toBe(204);
  const query = new PgDialect().sqlToQuery(mockWhere.mock.calls[0][0]);
  expect(query.params).toEqual([storyId, false, expect.any(String), 'view']);
  expect(mockInsert).toHaveBeenCalledWith(
    expect.objectContaining({ storyId, receiptId, authorId: readerId, scope: 'private_view' }),
  );
  expect(mockInsert).toHaveBeenCalledWith(
    expect.objectContaining({ eventName: 'story_share_qualified_open' }),
  );
  expect(mockUpdate).toHaveBeenLastCalledWith({
    storyShareItemId: analyticsReference(storyId),
    storyShareMethod: 'copy_link',
    storyShareScope: 'private_view',
    storyShareTouchedAt: expect.any(Date),
    storyShareExpiresAt: expect.any(Date),
  });
  const { storyShareExpiresAt, storyShareTouchedAt } = mockUpdate.mock.lastCall![0];
  expect(storyShareExpiresAt.getTime() - storyShareTouchedAt.getTime()).toBe(30 * 24 * 60 * 60_000);
});

it('does not refresh the original assistance or emit a second qualification after deduplication', async () => {
  mockOpened.mockResolvedValueOnce([]);
  await open();
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(mockInsert).toHaveBeenCalledTimes(1);
});

it('retains the existing public-share measurement with a public slug', async () => {
  mockGetCurrentAuthor.mockResolvedValueOnce({ userId: null });
  mockActiveReceipt.mockResolvedValueOnce({ authorId: null });
  expect((await open('public')).status).toBe(204);
  expect(mockInsert).toHaveBeenCalledWith(
    expect.objectContaining({ storyId, receiptId, scope: 'public' }),
  );
  expect(mockInsert).toHaveBeenCalledTimes(1);
  expect(mockUpdate).toHaveBeenCalledTimes(1);
});

it.each([
  ['no active link', undefined, 'private_view'],
  ['standard story without a collaborator', { ...publishedPremium, features: {} }, 'private_view'],
  ['unpublished premium story', { ...publishedPremium, status: 'writing' }, 'private_view'],
  ['premium link with edit scope', publishedPremium, 'private_edit'],
] as const)('does not record %s', async (_name, story, scope) => {
  mockWhere.mockResolvedValueOnce(story ? [story] : []);
  expect((await open(scope)).status).toBe(204);
  expect(mockTransaction).not.toHaveBeenCalled();
});

it('requires current consent and a scoped link cookie', async () => {
  mockRequestAnalyticsReceipt.mockReturnValueOnce(undefined);
  expect((await open()).status).toBe(204);
  expect((await open('private_view', 'invalid')).status).toBe(204);
  expect(mockWhere).not.toHaveBeenCalled();
});

it('records a valid preview arrival once per story and real session key without inserting a qualified read', async () => {
  mockGetCurrentAuthor.mockResolvedValue({ userId: null });
  mockActiveReceipt.mockResolvedValue({
    clientId: '123.456',
    sessionId: Math.floor(Date.now() / 1000),
  });
  await open('private_view', undefined, { event: 'open' });
  await open('private_view', undefined, { event: 'open' });
  expect(mockInsert).toHaveBeenCalledTimes(2);
  const [first, second] = mockInsert.mock.calls.map(([insert]) => insert);
  expect(first).toMatchObject({
    eventName: 'story_share_open',
    params: { story_share_item_id: analyticsReference(storyId) },
  });
  expect(first.dedupeKey).toBe(second.dedupeKey);
  expect(JSON.stringify(first)).not.toContain(shareToken);
  expect(mockUpdate).not.toHaveBeenCalled();
});

it('rejects owner previews and skips arrivals that lack an original analytics session', async () => {
  mockFindAuthor.mockResolvedValueOnce({ authorId: publishedPremium.owner });
  await open('private_view', undefined, { event: 'open' });
  expect(mockTransaction).not.toHaveBeenCalled();
  mockActiveReceipt.mockResolvedValueOnce({ authorId: readerId, clientId: 'fp.fake' });
  await open('private_view', undefined, { event: 'open' });
  mockActiveReceipt.mockResolvedValueOnce({
    authorId: readerId,
    clientId: '123.456',
    sessionId: Math.floor(Date.now() / 1000) - 31 * 60,
  });
  await open('private_view', undefined, { event: 'open' });
  expect(mockInsert).not.toHaveBeenCalled();
  expect(mockUpdate).not.toHaveBeenCalled();
});

it('rejects qualification with missing evidence, too little visible time, or cover-only activity', async () => {
  for (const evidence of [
    {},
    { event: 'qualified', interaction: 'page_turn', visibleMsec: 9_999, reader: { premium: true } },
    { event: 'qualified', interaction: 'page_turn', visibleMsec: 10_000 },
  ]) {
    await open('private_view', undefined, evidence);
  }
  expect(mockTransaction).not.toHaveBeenCalled();
});
