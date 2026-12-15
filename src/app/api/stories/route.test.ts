jest.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: ResponseInit) => ({
      status: init?.status ?? 200,
      headers: new Headers(init?.headers),
      json: async () => data,
    }),
  },
}));

const createStoryMock = jest.fn();
const getTotalStoriesCountMock = jest.fn();
const getPublishedStoriesMock = jest.fn();
const getCurrentAuthorMock = jest.fn().mockResolvedValue({ authorId: 'author-1' });
jest.mock('@/lib/auth', () => ({
  getCurrentAuthor: (...args: unknown[]) => getCurrentAuthorMock(...args),
}));
jest.mock('@/lib/referrals/http', () => ({
  linkReferralFromRequest: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/db/services', () => ({
  storyService: {
    createStory: (...args: unknown[]) => createStoryMock(...args),
    getTotalStoriesCount: () => getTotalStoriesCountMock(),
    getPublishedStories: () => getPublishedStoriesMock(),
  },
}));

const mockDb = { marker: 'db' };
const mockEnqueueAdConversion = jest.fn();
const mockAdContext = {
  adConsent: 'denied',
  sourceUrl: 'https://mythoria.pt',
  capturedAt: '2026-11-16T00:00:00.000Z',
};
jest.mock('@/db', () => ({ db: mockDb }));
jest.mock('@/lib/openai-ads/outbox', () => ({
  enqueueAdConversion: (...args: unknown[]) => mockEnqueueAdConversion(...args),
}));
jest.mock('@/lib/openai-ads/context', () => ({
  resolveAdContextSafely: jest.fn(async () => mockAdContext),
}));

import type { NextRequest } from 'next/server';
import { GET, POST } from './route';

describe('GET /api/stories', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('coalesces public count reads and refreshes the count after one minute', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    getTotalStoriesCountMock.mockResolvedValueOnce(37).mockResolvedValueOnce(0);
    const request = { url: 'https://mythoria.pt/api/stories?action=count' } as NextRequest;

    const responses = await Promise.all([GET(request), GET(request)]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      await expect(response.json()).resolves.toEqual({ count: 37 });
    }
    expect(getTotalStoriesCountMock).toHaveBeenCalledTimes(1);

    now.mockReturnValue(60_999);
    await expect((await GET(request)).json()).resolves.toEqual({ count: 37 });
    now.mockReturnValue(61_000);
    await expect((await GET(request)).json()).resolves.toEqual({ count: 0 });
    expect(getTotalStoriesCountMock).toHaveBeenCalledTimes(2);

    now.mockReturnValue(121_000);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    getTotalStoriesCountMock.mockRejectedValueOnce(new Error('database unavailable'));
    const unavailable = await GET(request);
    expect(unavailable.status).toBe(500);
    expect(unavailable.headers.get('Cache-Control')).toBe('no-store');
    await expect(unavailable.json()).resolves.toEqual({
      error: 'Failed to fetch total stories count',
    });

    getTotalStoriesCountMock.mockResolvedValueOnce(38);
    await expect((await GET(request)).json()).resolves.toEqual({ count: 38 });
    expect(getTotalStoriesCountMock).toHaveBeenCalledTimes(4);
  });

  it('leaves the published list action independent of the public counter', async () => {
    getPublishedStoriesMock.mockResolvedValue([{ storyId: 'published-story' }]);
    const response = await GET({ url: 'https://mythoria.pt/api/stories' } as NextRequest);

    await expect(response.json()).resolves.toEqual({ stories: [{ storyId: 'published-story' }] });
    expect(response.headers.has('Cache-Control')).toBe(false);
    expect(getTotalStoriesCountMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/stories', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('validates required fields', async () => {
    const response = (await POST({
      json: async () => ({ title: '', authorId: '' }),
    } as unknown as NextRequest)) as { status: number; json: () => Promise<unknown> };

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Title is required' });
    expect(createStoryMock).not.toHaveBeenCalled();
    expect(mockEnqueueAdConversion).not.toHaveBeenCalled();
  });

  it('enqueues story_creation_started after creation and returns its event id', async () => {
    createStoryMock.mockResolvedValue({ storyId: 'story-9', status: 'temporary' });
    const response = (await POST({
      json: async () => ({ title: 'Quest' }),
    } as unknown as NextRequest)) as { status: number; json: () => Promise<unknown> };

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ adEventId: 'story_start_story-9' });
    expect(mockEnqueueAdConversion).toHaveBeenCalledWith(mockDb, {
      conversion: expect.objectContaining({
        customEventName: 'story_creation_started',
        eventId: 'story_start_story-9',
      }),
      authorId: 'author-1',
      adContext: mockAdContext,
    });
  });

  it('defaults status to temporary unless explicitly allowed', async () => {
    createStoryMock.mockResolvedValue({ storyId: 'story-1', status: 'temporary' });

    const response = (await POST({
      json: async () => ({ title: 'Quest', authorId: 'forged-author', status: 'something-else' }),
    } as unknown as NextRequest)) as { status: number; json: () => Promise<unknown> };

    expect(response.status).toBe(201);
    expect(createStoryMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Quest', authorId: 'author-1', status: 'temporary' }),
    );

    createStoryMock.mockResolvedValue({ storyId: 'story-2', status: 'draft' });
    await POST({
      json: async () => ({ title: 'Quest 2', authorId: 'author-1', status: 'draft' }),
    } as unknown as NextRequest);

    expect(createStoryMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Quest 2', authorId: 'author-1', status: 'draft' }),
    );
  });
});
