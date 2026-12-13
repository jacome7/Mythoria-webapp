import { randomUUID } from 'node:crypto';
import { createLogger, format, transports } from 'winston';
import { z } from 'zod';
import { body, handle, owner } from '@/lib/biographer/http';
import { failures, stages } from '@/utils/biographer/voice-startup';

const elapsed = z.number().int().min(0).max(600000);
const report = z.strictObject({
  attemptId: z.uuidv4().optional(),
  mode: z.enum(['live', 'dictation']),
  stage: z.enum(stages),
  outcome: z.enum(['ready', 'cancelled', ...failures]),
  elapsedMs: elapsed,
  times: z.partialRecord(z.enum(stages), elapsed),
});
const log = createLogger({
  defaultMeta: { service: 'mythoria-webapp', component: 'biographer-voice' },
  format: format.combine(format.timestamp(), format.json()),
  transports: [new transports.Console()],
});

function browser(agent: string) {
  if (/Edg(?:A|iOS)?\//.test(agent)) return 'Edge';
  if (/Firefox|FxiOS/.test(agent)) return 'Firefox';
  if (/Chrome|CriOS/.test(agent)) return 'Chrome';
  if (/Safari/.test(agent)) return 'Safari';
  return 'Other';
}

export const POST = (request: Request) =>
  handle(async () => {
    const site = request.headers.get('sec-fetch-site');
    if (
      (site && site !== 'same-origin') ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json'
    )
      throw new SyntaxError();
    await owner();
    const data = report.parse(await body(request, 1024));
    const agent = request.headers.get('user-agent') ?? '';
    const level = ['ready', 'cancelled'].includes(data.outcome) ? 'info' : 'warn';
    log.log(level, 'Biographer voice startup', {
      ...data,
      attemptId: data.attemptId ?? randomUUID(),
      browser: browser(agent),
      platform: /iPhone|iPad|iPod/.test(agent)
        ? 'iOS'
        : /Android/.test(agent)
          ? 'Android'
          : 'Other',
    });
    return { ok: true };
  });
