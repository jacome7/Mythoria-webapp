import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { createLogger, format, transports } from 'winston';
import { db } from '@/db';
import { authors, leads } from '@/db/schema';

const logger = createLogger({
  defaultMeta: { service: 'mythoria-webapp', component: 'one-click-unsubscribe' },
  format: format.combine(format.timestamp(), format.json()),
  transports: [new transports.Console()],
});

// Notification Engine signs the recipient type and UUID with a purpose-specific prefix.
const tokenPattern =
  /^(user|lead)\.([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.([A-Za-z0-9_-]{43})$/i;

export async function POST(request: Request) {
  const match = tokenPattern.exec(new URL(request.url).searchParams.get('t') ?? '');
  if (!match) return new Response(null, { status: 400 });
  const [, kind, id, signature] = match;
  const secret = process.env.SURVEY_LINK_SECRET;
  if (!secret || secret.length < 32) {
    logger.error('Unsubscribe signing key unavailable');
    return new Response(null, { status: 503 });
  }
  const expected = createHmac('sha256', secret)
    .update('unsubscribe:v1:' + kind + '.' + id)
    .digest('base64url');
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
    return new Response(null, { status: 403 });

  const form = await request.formData().catch(() => null);
  if (form?.get('List-Unsubscribe') !== 'One-Click') return new Response(null, { status: 400 });

  try {
    // Repeated POSTs must not rewrite the preference or advance its timestamp.
    const changed =
      kind === 'lead'
        ? await db
            .update(leads)
            .set({ emailStatus: 'unsub', lastUpdatedAt: new Date() })
            .where(and(eq(leads.id, id), sql`${leads.emailStatus} is distinct from 'unsub'`))
            .returning({ id: leads.id })
        : await db
            .update(authors)
            .set({ notificationPreference: 'essential' })
            .where(
              and(
                eq(authors.authorId, id),
                sql`${authors.notificationPreference} is distinct from 'essential'`,
              ),
            )
            .returning({ id: authors.authorId });
    logger.info('Unsubscribe processed', { kind, changed: changed.length > 0 });
    return new Response(null, { status: 204 });
  } catch {
    logger.error('Unsubscribe update failed', { kind });
    return new Response(null, { status: 503 });
  }
}
