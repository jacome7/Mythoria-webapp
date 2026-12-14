jest.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => data,
    }),
  },
}));

const getCurrentAuthorMock = jest.fn();
const getStoryByIdMock = jest.fn();
const getPricingByServiceCodeMock = jest.fn();
const getAuthorCreditBalanceMock = jest.fn();
const updateStoryMock = jest.fn();
const publishAudiobookRequestMock = jest.fn();
const startProductGenerationMock = jest.fn();
const markProductGenerationQueuedMock = jest.fn();
const compensateProductGenerationMock = jest.fn();
const resolveServerAnalyticsContextMock = jest.fn();
const loadPublishedPremiumBookMock = jest.fn();

jest.mock('@/lib/premium-children-book/storage', () => ({
  loadPublishedPremiumBook: (...args: unknown[]) => loadPublishedPremiumBookMock(...args),
}));

jest.mock('@/lib/auth', () => ({
  getCurrentAuthor: () => getCurrentAuthorMock(),
}));

jest.mock('@/db/services', () => ({
  storyService: {
    getStoryById: (...args: unknown[]) => getStoryByIdMock(...args),
    updateStory: (...args: unknown[]) => updateStoryMock(...args),
  },
  pricingService: {
    getStoryProductProfile: jest.fn().mockResolvedValue('standard'),
    getPricingByServiceCode: (...args: unknown[]) => getPricingByServiceCodeMock(...args),
  },
  creditService: {
    getAuthorCreditBalance: (...args: unknown[]) => getAuthorCreditBalanceMock(...args),
  },
}));

jest.mock('@/lib/pubsub', () => ({
  publishAudiobookRequest: (...args: unknown[]) => publishAudiobookRequestMock(...args),
}));

jest.mock('@/lib/analytics/server-context', () => ({
  resolveServerAnalyticsContext: (...args: unknown[]) => resolveServerAnalyticsContextMock(...args),
}));

jest.mock('@/lib/product-generation', () => ({
  InsufficientProductCreditsError: class InsufficientProductCreditsError extends Error {},
  startProductGeneration: (...args: unknown[]) => startProductGenerationMock(...args),
  markProductGenerationQueued: (...args: unknown[]) => markProductGenerationQueuedMock(...args),
  compensateProductGeneration: (...args: unknown[]) => compensateProductGenerationMock(...args),
}));

const mockAdContext = {
  adConsent: 'granted',
  sourceUrl: 'https://mythoria.pt/en-US/stories/listen/:id',
  capturedAt: '2026-11-16T00:00:00.000Z',
};
jest.mock('@/lib/openai-ads/context', () => ({
  resolveAdContextSafely: jest.fn(async () => mockAdContext),
}));

import type { NextRequest } from 'next/server';
import { POST } from './route';

afterEach(() => jest.restoreAllMocks());

describe('POST /api/stories/[storyId]/generate-audiobook', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getCurrentAuthorMock.mockResolvedValue({ authorId: 'author-1', clerkUserId: 'clerk-1' });
    resolveServerAnalyticsContextMock.mockResolvedValue({});
  });

  const request = (body: Record<string, unknown> = {}) =>
    ({
      json: async () => body,
      headers: { get: () => 'request-1' },
      cookies: { get: () => undefined },
    }) as unknown as NextRequest;

  it('enforces ownership and published-state checks before charging credits', async () => {
    getStoryByIdMock.mockResolvedValueOnce({
      storyId: 'story-1',
      authorId: 'other-author',
      status: 'published',
    });

    const unauthorizedStoryResponse = (await POST(request(), {
      params: Promise.resolve({ storyId: 'story-1' }),
    })) as { status: number; json: () => Promise<unknown> };

    expect(unauthorizedStoryResponse.status).toBe(404);
    await expect(unauthorizedStoryResponse.json()).resolves.toEqual({
      error: 'Story not found or access denied',
    });

    getStoryByIdMock.mockResolvedValueOnce({
      storyId: 'story-2',
      authorId: 'author-1',
      status: 'draft',
    });

    const unpublishedResponse = (await POST(request(), {
      params: Promise.resolve({ storyId: 'story-2' }),
    })) as { status: number; json: () => Promise<unknown> };

    expect(unpublishedResponse.status).toBe(400);
    await expect(unpublishedResponse.json()).resolves.toEqual({
      error: 'Story must be completed to generate audiobook',
    });
    expect(startProductGenerationMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid voice with 400 before charging credits', async () => {
    getStoryByIdMock.mockResolvedValue({
      storyId: 'story-1',
      authorId: 'author-1',
      status: 'published',
      targetAudience: 'children_3-6',
    });

    const response = (await POST(request({ voice: 'natural_female' }), {
      params: Promise.resolve({ storyId: 'story-1' }),
    })) as { status: number; json: () => Promise<{ error: string }> };

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('Invalid voice');
    expect(startProductGenerationMock).not.toHaveBeenCalled();
  });

  it('verifies the premium edition before charging and pins the queued narration to it', async () => {
    const revision = 'af14c317-c9c8-4922-87e2-67983cd2ae81';
    const features = { premiumBook: { state: 'published' } };
    getStoryByIdMock.mockResolvedValue({
      storyId: 'story-1',
      authorId: 'author-1',
      status: 'published',
      features,
    });
    loadPublishedPremiumBookMock.mockResolvedValue({ revision });
    getPricingByServiceCodeMock.mockResolvedValue({ credits: 5 });
    startProductGenerationMock.mockImplementation(async ({ idempotencyKey }) => ({
      request: { runId: 'run-1', status: 'pending', idempotencyKey },
      remainingCredits: 10,
    }));
    publishAudiobookRequestMock.mockResolvedValue('message-1');

    const rejected = await POST(request({ premiumRevision: 'older' }), {
      params: Promise.resolve({ storyId: 'story-1' }),
    });
    expect(rejected.status).toBe(409);
    expect(startProductGenerationMock).not.toHaveBeenCalled();

    const response = await POST(request({ premiumRevision: revision }), {
      params: Promise.resolve({ storyId: 'story-1' }),
    });
    expect(response.status).toBe(202);
    expect(loadPublishedPremiumBookMock).toHaveBeenCalledWith('story-1', 'author-1', features);
    expect(startProductGenerationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        creditsSpent: 5,
        idempotencyKey: expect.stringMatching(`^premium-audiobook:${revision}:`),
      }),
    );
    expect(publishAudiobookRequestMock).toHaveBeenCalledWith(
      expect.objectContaining({ premiumRevision: revision }),
    );
    expect(updateStoryMock).not.toHaveBeenCalled();
  });

  it('does not enqueue or report success for another edition’s active request', async () => {
    const revision = 'af14c317-c9c8-4922-87e2-67983cd2ae81';
    getStoryByIdMock.mockResolvedValue({
      storyId: 'story-1',
      authorId: 'author-1',
      status: 'published',
      features: { premiumBook: {} },
    });
    loadPublishedPremiumBookMock.mockResolvedValue({ revision });
    getPricingByServiceCodeMock.mockResolvedValue({ credits: 5 });
    startProductGenerationMock.mockResolvedValue({
      request: {
        runId: 'old-run',
        status: 'queued',
        idempotencyKey: 'premium-audiobook:old:request',
      },
      remainingCredits: 10,
      duplicate: true,
    });
    const response = await POST(request({ premiumRevision: revision }), {
      params: Promise.resolve({ storyId: 'story-1' }),
    });
    expect(response.status).toBe(409);
    expect(publishAudiobookRequestMock).not.toHaveBeenCalled();
  });

  it('falls back to the recommended voice for the story audience when voice is missing', async () => {
    getStoryByIdMock.mockResolvedValue({
      storyId: 'story-1',
      authorId: 'author-1',
      status: 'published',
      targetAudience: 'adult_18+',
    });
    getPricingByServiceCodeMock.mockResolvedValue({ credits: 5 });
    startProductGenerationMock.mockResolvedValue({
      request: { runId: 'run-1', status: 'pending' },
      remainingCredits: 10,
    });
    publishAudiobookRequestMock.mockResolvedValue('message-1');

    const response = (await POST(request({}), {
      params: Promise.resolve({ storyId: 'story-1' }),
    })) as { status: number };

    expect(response.status).toBe(202);
    expect(publishAudiobookRequestMock).toHaveBeenCalledWith(
      expect.objectContaining({ voice: 'Charon' }),
    );
  });

  it('creates one durable request before publishing and records the queued event', async () => {
    getStoryByIdMock.mockResolvedValue({
      storyId: 'story-1',
      authorId: 'author-1',
      status: 'published',
    });
    getPricingByServiceCodeMock.mockResolvedValue({ credits: 5 });
    getAuthorCreditBalanceMock.mockResolvedValue(15);
    startProductGenerationMock.mockResolvedValue({
      request: { runId: 'run-fixed-123', status: 'pending' },
      remainingCredits: 10,
      duplicate: false,
    });
    updateStoryMock.mockResolvedValue({});
    publishAudiobookRequestMock.mockResolvedValue('message-1');

    const response = (await POST(request({ voice: 'Sulafat', includeBackgroundMusic: true }), {
      params: Promise.resolve({ storyId: 'story-1' }),
    })) as { status: number; json: () => Promise<unknown> };

    expect(response.status).toBe(202);
    expect(startProductGenerationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'audiobook_generation',
        authorId: 'author-1',
        storyId: 'story-1',
        idempotencyKey: 'request-1',
        creditsSpent: 5,
        adContext: mockAdContext,
      }),
    );
    expect(publishAudiobookRequestMock).toHaveBeenCalledWith(
      expect.objectContaining({ storyId: 'story-1', runId: 'run-fixed-123' }),
    );
    expect(startProductGenerationMock.mock.invocationCallOrder[0]).toBeLessThan(
      publishAudiobookRequestMock.mock.invocationCallOrder[0],
    );
    expect(markProductGenerationQueuedMock).toHaveBeenCalledWith('run-fixed-123', 'message-1');
    await expect(response.json()).resolves.toMatchObject({
      runId: 'run-fixed-123',
      adEventId: 'audiobook_run-fixed-123',
    });
  });

  it('compensates credits idempotently and reverts status when publish fails', async () => {
    getStoryByIdMock.mockResolvedValue({
      storyId: 'story-1',
      authorId: 'author-1',
      status: 'published',
    });
    getPricingByServiceCodeMock.mockResolvedValue({ credits: 5 });
    getAuthorCreditBalanceMock.mockResolvedValue(20);
    startProductGenerationMock.mockResolvedValue({
      request: { runId: 'run-fixed-123', status: 'pending' },
      remainingCredits: 15,
      duplicate: false,
    });
    updateStoryMock.mockResolvedValue({});
    const errorLog = jest.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    publishAudiobookRequestMock.mockRejectedValue(new Error('pubsub down'));

    const response = (await POST(request({ voice: 'Sulafat', includeBackgroundMusic: true }), {
      params: Promise.resolve({ storyId: 'story-1' }),
    })) as { status: number; json: () => Promise<unknown> };

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: 'Failed to start audiobook generation workflow',
    });

    expect(updateStoryMock).toHaveBeenNthCalledWith(1, 'story-1', {
      audiobookStatus: 'generating',
    });
    expect(updateStoryMock).toHaveBeenNthCalledWith(2, 'story-1', { audiobookStatus: null });
    expect(compensateProductGenerationMock).toHaveBeenCalledWith(
      'run-fixed-123',
      'queue',
      'pubsub_publish_failed',
    );
    expect(errorLog).toHaveBeenCalledWith(
      'Failed to publish audiobook request:',
      new Error('pubsub down'),
    );
  });

  it('does not compensate when Pub/Sub accepted the run but outbox persistence must be retried', async () => {
    getStoryByIdMock.mockResolvedValue({
      storyId: 'story-1',
      authorId: 'author-1',
      status: 'published',
    });
    getPricingByServiceCodeMock.mockResolvedValue({ credits: 5 });
    getAuthorCreditBalanceMock.mockResolvedValue(20);
    startProductGenerationMock.mockResolvedValue({
      request: { runId: 'run-fixed-123', status: 'pending' },
      remainingCredits: 15,
      duplicate: false,
    });
    updateStoryMock.mockResolvedValue({});
    publishAudiobookRequestMock.mockResolvedValue('message-1');
    const errorLog = jest.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    markProductGenerationQueuedMock.mockRejectedValue(new Error('database unavailable'));

    const response = (await POST(request(), {
      params: Promise.resolve({ storyId: 'story-1' }),
    })) as { status: number };

    expect(response.status).toBe(500);
    expect(compensateProductGenerationMock).not.toHaveBeenCalled();
    expect(updateStoryMock).not.toHaveBeenCalledWith('story-1', { audiobookStatus: null });
    expect(errorLog).toHaveBeenCalledWith(
      'Error generating audiobook:',
      new Error('database unavailable'),
    );
  });
});
