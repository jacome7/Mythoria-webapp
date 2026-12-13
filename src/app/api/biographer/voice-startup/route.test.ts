/** @jest-environment node */
import { POST } from './route';
import { getCurrentAuthor } from '@/lib/auth';
import { createLogger } from 'winston';

jest.mock('@/lib/auth', () => ({ getCurrentAuthor: jest.fn() }));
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
jest.mock('@/lib/biographer/validation', () => ({ biographerEnabled: () => true }));
jest.mock('winston', () => {
  const logger = { log: jest.fn() };
  return { ...jest.requireActual('winston'), createLogger: () => logger };
});
const log = createLogger().log as jest.Mock;
const report = {
  attemptId: '22222222-2222-4222-8222-222222222222',
  mode: 'live',
  stage: 'microphone',
  outcome: 'permission',
  elapsedMs: 252,
  times: { preflight: 0, context: 1, microphone: 6 },
};
function post(payload: unknown, site = 'same-origin') {
  return POST(
    new Request('https://mythoria.pt/api/biographer/voice-startup', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': site,
        'user-agent': 'iPhone CriOS/151.0 private-marker Safari/605.1',
      },
      body: JSON.stringify(payload),
    }),
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  (getCurrentAuthor as jest.Mock).mockResolvedValue({ authorId: 'private-owner' });
});

it('logs only validated timings and coarse browser details', async () => {
  expect((await post(report)).status).toBe(200);
  expect(log).toHaveBeenCalledWith('warn', 'Biographer voice startup', {
    ...report,
    browser: 'Chrome',
    platform: 'iOS',
  });
  expect(JSON.stringify(log.mock.calls)).not.toContain('private');
  expect(
    (await post({ ...report, stage: 'capture', outcome: 'ready', mode: 'dictation' })).status,
  ).toBe(200);
  expect(log).toHaveBeenLastCalledWith(
    'info',
    expect.any(String),
    expect.objectContaining({ outcome: 'ready' }),
  );
});
it('rejects unauthenticated, cross-site, oversized and out-of-contract data without logging it', async () => {
  (getCurrentAuthor as jest.Mock).mockResolvedValueOnce(null);
  expect((await post(report)).status).toBe(401);
  expect((await post(report, 'cross-site')).status).toBe(400);
  expect((await post({ ...report, text: 'x'.repeat(1025) })).status).toBe(413);
  for (const extras of [
    { ticket: 'secret' },
    { times: { transcript: 0 } },
    { outcome: 'raw exception' },
    { attemptId: 'customer' },
    { elapsedMs: -1 },
  ]) {
    expect((await post({ ...report, ...extras })).status).toBe(400);
  }
  expect(log).not.toHaveBeenCalled();
});
