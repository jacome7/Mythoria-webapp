import { NextRequest, NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { poolStats, withMeasuredConnection } from '@/db';
import { createLogger, format, transports } from 'winston';
import { authors } from '@/db/schema';
import { auth } from '@clerk/nextjs/server';
import { readEmailCampaignAttribution } from '@/lib/email-campaign-attribution';
import { notificationClient } from '@/lib/notifications/client';

const ATTRIBUTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const log = createLogger({ format: format.json(), transports: [new transports.Console()] });
function transient(error: unknown) {
  for (let depth = 0; depth < 4 && error instanceof Error; depth++, error = error.cause) {
    if (
      /^(08[0-9A-Z]{3}|57P0[123]|53300|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE)$/.test(
        (error as NodeJS.ErrnoException).code ?? '',
      ) ||
      /connection terminated|connection timeout|timeout exceeded when trying to connect/i.test(
        error.message,
      )
    )
      return true;
  }
  return false;
}
async function runQuery<T>(stage: string, query: () => Promise<T>) {
  const start = performance.now();
  try {
    return await query();
  } catch (error) {
    if (!transient(error)) throw error;
    log.warn('Attribution database retry', {
      stage,
      elapsedMs: Math.round(performance.now() - start),
      ...poolStats(),
    });
    await new Promise((resolve) => setTimeout(resolve, 150 + Math.floor(Math.random() * 150)));
    return query();
  }
}
export async function POST(request: NextRequest) {
  const started = performance.now();
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ linked: false }, { status: 401 });
    const recipientRecordId = readEmailCampaignAttribution(request);
    if (!recipientRecordId) return NextResponse.json({ linked: false, processed: true });
    const [author] = await runQuery('lookup', () =>
      withMeasuredConnection(async (connection) =>
        connection
          .select({
            authorId: authors.authorId,
            email: authors.email,
            createdAt: authors.createdAt,
          })
          .from(authors)
          .where(eq(authors.clerkUserId, userId))
          .limit(1),
      ),
    );
    if (!author) return NextResponse.json({ linked: false }, { status: 503 });
    const recipient = await notificationClient.resolveCampaignAttribution(recipientRecordId);
    if (!recipient?.clickedAt) return NextResponse.json({ linked: false }, { status: 503 });

    const clickedAt = new Date(recipient.clickedAt);
    const createdAt = new Date(author.createdAt);
    const eligible =
      recipient.recipientType === 'lead' &&
      recipient.email.trim().toLowerCase() === author.email.trim().toLowerCase() &&
      createdAt >= clickedAt &&
      createdAt.getTime() <= clickedAt.getTime() + ATTRIBUTION_WINDOW_MS;

    if (!eligible) return NextResponse.json({ linked: false, processed: true });

    const updated = await runQuery('link', () =>
      withMeasuredConnection(async (connection) =>
        connection
          .update(authors)
          .set({ acquisitionCampaignRecipientId: recipientRecordId })
          .where(
            and(
              eq(authors.authorId, author.authorId),
              isNull(authors.acquisitionCampaignRecipientId),
            ),
          )
          .returning({ authorId: authors.authorId }),
      ),
    );

    return NextResponse.json({ linked: updated.length > 0, processed: true });
  } catch (error) {
    const retryable = transient(error);
    log.log(retryable ? 'warn' : 'error', 'Campaign attribution unavailable', {
      retryable,
      elapsedMs: Math.round(performance.now() - started),
      ...poolStats(),
    });
    return NextResponse.json({ linked: false }, { status: retryable ? 503 : 500 });
  }
}
