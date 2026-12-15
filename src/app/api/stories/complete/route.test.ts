import { DirectPaymentError } from '@/lib/direct-payments';
jest.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => data,
    }),
  },
}));

const getCurrentAuthorMock = jest.fn();
const startStoryGenerationMock = jest.fn();
const resolveServerAnalyticsContextMock = jest.fn();

jest.mock('@/lib/auth', () => ({ getCurrentAuthor: () => getCurrentAuthorMock() }));
jest.mock('@/lib/story-generation', () => ({
  startStoryGeneration: (...args: unknown[]) => startStoryGenerationMock(...args),
}));
jest.mock('@/lib/analytics/server-context', () => ({
  resolveServerAnalyticsContext: (...args: unknown[]) => resolveServerAnalyticsContextMock(...args),
}));

const mockAdContext = {
  adConsent: 'denied',
  sourceUrl: 'https://mythoria.pt',
  capturedAt: '2026-11-16T00:00:00.000Z',
};
jest.mock('@/lib/openai-ads/context', () => ({
  resolveAdContextSafely: jest.fn(async () => mockAdContext),
}));

import type { NextRequest } from 'next/server';
import { POST } from './route';

const validBody = {
  storyId: '11111111-1111-4111-8111-111111111111',
  idempotencyKey: '22222222-2222-4222-8222-222222222222',
  features: { ebook: true, printed: false, audiobook: false },
};

const requestFor = (body: unknown, attributionId?: string) =>
  ({
    json: async () => body,
    cookies: {
      get: (name: string) =>
        name === 'mythoria_attribution' && attributionId ? { value: attributionId } : undefined,
    },
  }) as unknown as NextRequest;

describe('POST /api/stories/complete', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getCurrentAuthorMock.mockResolvedValue({
      authorId: 'author-1',
      clerkUserId: 'user-1',
    });
    resolveServerAnalyticsContextMock.mockResolvedValue({});
  });

  it('returns 400 for a request without an idempotency key', async () => {
    const response = await POST(
      requestFor({ storyId: validBody.storyId, features: validBody.features }),
    );
    expect(response.status).toBe(400);
    expect(startStoryGenerationMock).not.toHaveBeenCalled();
  });

  it('returns only allowlisted field names and codes for invalid completion inputs', async () => {
    const response = await POST(
      requestFor({
        ...validBody,
        features: { ebook: 'private-content', printed: false, audiobook: false },
        customAuthor: 'x'.repeat(256),
        dedicationMessage: { 'private-key': 'private-value' },
      }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'Invalid request data',
      details: [
        { field: 'features.ebook', code: 'invalid' },
        { field: 'dedicationMessage', code: 'invalid' },
        { field: 'customAuthor', code: 'too_long' },
      ],
    });
    expect(resolveServerAnalyticsContextMock).not.toHaveBeenCalled();
    expect(startStoryGenerationMock).not.toHaveBeenCalled();
  });

  it('returns the durable queue result with 202', async () => {
    startStoryGenerationMock.mockResolvedValue({
      storyId: validBody.storyId,
      runId: '33333333-3333-4333-8333-333333333333',
      status: 'queued',
      remainingCredits: 7,
      duplicate: false,
    });
    const response = await POST(requestFor(validBody));
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      status: 'queued',
      remainingCredits: 7,
      adEventId: 'story_33333333-3333-4333-8333-333333333333',
    });
    expect(startStoryGenerationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: 'author-1',
        clerkUserId: 'user-1',
        idempotencyKey: validBody.idempotencyKey,
        adContext: mockAdContext,
      }),
    );
  });

  it('warns only when analytics consent was granted but the GA4 context is missing', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      startStoryGenerationMock.mockResolvedValue({ storyId: validBody.storyId, status: 'queued' });
      await POST(requestFor(validBody));
      expect(warn).not.toHaveBeenCalled();
      resolveServerAnalyticsContextMock.mockResolvedValue({
        consent: { analyticsStorage: 'granted' },
      });
      await POST(requestFor(validBody));
      expect(warn).toHaveBeenCalledWith(
        '[Analytics] Story completion has no consented GA4 context',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('requires an order before publishing', async () => {
    startStoryGenerationMock.mockRejectedValue(new DirectPaymentError('payment_required', 402));
    const response = await POST(requestFor(validBody));
    expect(response.status).toBe(402);
    await expect(response.json()).resolves.toEqual({ error: 'payment_required' });
  });

  it('binds a current-author attribution and its validated intent to story generation', async () => {
    resolveServerAnalyticsContextMock.mockResolvedValue({
      attributionId: 'attribution-1',
      primaryIntent: 'grandparents',
    });
    startStoryGenerationMock.mockResolvedValue({
      storyId: validBody.storyId,
      runId: '33333333-3333-4333-8333-333333333333',
      status: 'queued',
      remainingCredits: 7,
      duplicate: false,
    });

    const response = await POST(requestFor(validBody, 'attribution-1'));
    expect(response.status).toBe(202);
    expect(startStoryGenerationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: 'author-1',
        attributionId: 'attribution-1',
        primaryIntent: 'grandparents',
      }),
    );
  });

  it('never forwards an invalid stored intent', async () => {
    resolveServerAnalyticsContextMock.mockResolvedValue({ attributionId: 'attribution-1' });
    startStoryGenerationMock.mockResolvedValue({
      storyId: validBody.storyId,
      status: 'queued',
    });

    await POST(requestFor(validBody, 'attribution-1'));
    expect(startStoryGenerationMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ primaryIntent: 'unknown' }),
    );
  });
});
