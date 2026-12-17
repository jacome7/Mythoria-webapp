import { body, handle, internal } from '@/lib/biographer/http';
import { sgwFetch } from '@/lib/sgw-client';
import { z } from 'zod';

const count = z.number().int().min(0).max(10_000_000);
const liveUsage = z
  .object({
    eventId: z.uuid(),
    authorId: z.uuid(),
    projectId: z.uuid(),
    model: z.enum(['gemini-3.8-live', 'gemini-4-live', 'gemini-live-1']),
    operation: z.enum(['interview', 'dictation']),
    inputTokens: count,
    outputTokens: count,
    audioInputTokens: count,
    audioOutputTokens: count,
    imageInputTokens: count,
    cachedTextTokens: count.optional(),
    cachedAudioTokens: count.optional(),
    cachedImageTokens: count.optional(),
    thinkingTokens: count,
    estimated: z.boolean(),
  })
  .strict()
  .refine(
    (v) =>
      v.inputTokens >= v.audioInputTokens + v.imageInputTokens &&
      v.outputTokens >= v.audioOutputTokens + v.thinkingTokens &&
      (v.cachedTextTokens ?? 0) <= v.inputTokens - v.audioInputTokens - v.imageInputTokens &&
      (v.cachedAudioTokens ?? 0) <= v.audioInputTokens &&
      (v.cachedImageTokens ?? 0) <= v.imageInputTokens,
  );

// The dedicated gateway has a WebApp callback key only. Keep the SGW key server-side.
export const POST = (request: Request) =>
  handle(async () => {
    internal(request);
    const event = liveUsage.parse(await body(request));
    const result = await sgwFetch('/api/biographer/usage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(6000),
    });
    if (!result.ok) throw new Error('Usage delivery failed');
    return { ok: true };
  });
