import { and, desc, eq, sql } from 'drizzle-orm';
import type { db } from '@/db';
import { stories, storyGenerationRequests } from '@/db/schema';
import {
  draftPremiumBookMarker,
  readPremiumBookMarker,
  storyFeatureRecord,
} from '@/lib/premium-children-book/contract';
import { isBookFormatEditable } from '@/lib/premium-children-book/selection';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const terminalDirectStoryFailures = ['failed', 'blocked', 'cancelled'];

export async function prepareDirectStoryRetry(
  tx: Transaction,
  input: { authorId: string; storyId: string; runId: string },
) {
  // Match generation acceptance and SGW's story-then-request lock order.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.authorId}))`);
  const [story] = await tx
    .select({ status: stories.status, features: stories.features })
    .from(stories)
    .where(and(eq(stories.storyId, input.storyId), eq(stories.authorId, input.authorId)))
    .for('update');
  if (!story) return false;
  const [latest] = await tx
    .select()
    .from(storyGenerationRequests)
    .where(eq(storyGenerationRequests.storyId, input.storyId))
    .orderBy(desc(storyGenerationRequests.createdAt), desc(storyGenerationRequests.runId))
    .limit(1)
    .for('update');
  if (
    String(latest?.runId) !== input.runId ||
    latest?.authorId !== input.authorId ||
    !latest.directOrderId ||
    !latest.terminalAt ||
    !terminalDirectStoryFailures.includes(latest.status)
  ) {
    return false;
  }
  const marker = readPremiumBookMarker(story.features);
  if (isBookFormatEditable(story.status)) return !marker || marker.state === 'draft';
  if (
    story.status !== 'writing' ||
    (marker && (marker.state !== 'queued' || marker.revision !== input.runId))
  ) {
    return false;
  }

  await tx
    .update(stories)
    .set({
      status: 'draft',
      storyGenerationStatus: 'failed',
      updatedAt: new Date(),
      ...(marker && {
        features: { ...storyFeatureRecord(story.features), premiumBook: draftPremiumBookMarker },
      }),
    })
    .where(eq(stories.storyId, input.storyId));
  return true;
}
