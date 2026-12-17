/** @jest-environment node */
import { POST } from './route';
import { sgwFetch } from '@/lib/sgw-client';
jest.mock('@/lib/sgw-client', () => ({ sgwFetch: jest.fn() }));
jest.mock('@/lib/auth', () => ({}));
jest.mock('@/db/services/biographer', () => ({
  BiographerError: class extends Error {
    constructor(
      message: string,
      public status: number,
    ) {
      super(message);
    }
  },
}));
jest.mock('@/lib/biographer/validation', () => ({}));
const id = '22222222-2222-4222-8222-222222222222';
const event = {
  eventId: id,
  authorId: id,
  projectId: id,
  model: 'gemini-live-1',
  operation: 'interview',
  inputTokens: 35,
  outputTokens: 20,
  audioInputTokens: 30,
  audioOutputTokens: 19,
  thinkingTokens: 0,
  imageInputTokens: 0,
  cachedTextTokens: 5,
  cachedAudioTokens: 20,
  cachedImageTokens: 0,
  estimated: false,
};
const call = (payload: unknown, key = 'test') =>
  POST(
    new Request('https://example.test/api/biographer/internal/usage', {
      method: 'POST',
      headers: { 'x-api-key': key },
      body: JSON.stringify(payload),
    }),
  );
beforeEach(() => {
  jest.replaceProperty(process, 'env', { ...process.env, BIOGRAPHER_INTERNAL_API_KEY: 'test' });
  jest.clearAllMocks();
});
afterEach(() => {
  jest.restoreAllMocks();
});
it('requires gateway authentication and rejects private content or invalid splits', async () => {
  expect((await call(event, 'wrong')).status).toBe(401);
  expect((await call({ ...event, text: 'private' })).status).toBe(400);
  expect((await call({ ...event, audioInputTokens: 36 })).status).toBe(400);
  expect((await call({ ...event, cachedTextTokens: 6 })).status).toBe(400);
  expect((await call({ ...event, cachedAudioTokens: 31 })).status).toBe(400);
  expect((await call({ ...event, cachedImageTokens: 1 })).status).toBe(400);
  expect(sgwFetch).not.toHaveBeenCalled();
});
it.each(['gemini-3.8-live', 'gemini-4-live'])(
  'accepts legacy usage without cache counters for %s',
  async (model) => {
    jest.mocked(sgwFetch).mockResolvedValueOnce(new Response('{}'));
    expect(
      (
        await call({
          ...event,
          model,
          cachedTextTokens: undefined,
          cachedAudioTokens: undefined,
          cachedImageTokens: undefined,
        })
      ).status,
    ).toBe(200);
  },
);
it('relays only validated usage with its stable id and reports delivery failure', async () => {
  jest
    .mocked(sgwFetch)
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response('{}'));
  expect((await call(event)).status).toBe(500);
  expect((await call(event)).status).toBe(200);
  expect(sgwFetch).toHaveBeenCalledWith(
    '/api/biographer/usage',
    expect.objectContaining({ method: 'POST', body: expect.any(String) }),
  );
  for (const [, init] of jest.mocked(sgwFetch).mock.calls)
    expect(JSON.parse(String(init?.body))).toEqual(event);
});
