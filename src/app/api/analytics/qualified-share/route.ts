import { createHash } from 'node:crypto';
import { auth } from '@clerk/nextjs/server';
import { NextRequest, NextResponse } from 'next/server';
import { and, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import {
  analyticsAttributions,
  analyticsOutbox,
  chapters,
  qualifiedShareOpens,
  shareLinks,
  stories,
  storyCollaborators,
} from '@/db/schema';
import { authorService } from '@/db/services';
import { analyticsReference } from '@/lib/analytics/reference';
import { storyShareEventParams, storyShareFromCampaign } from '@/lib/analytics/story-share';
import {
  parseReaderLinkReference,
  readerLinkCookie,
  shareLinkFingerprint,
} from '@/lib/analytics/story-share-link';
import { getPublishedPremiumRevision } from '@/lib/premium-children-book/audiobook';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';
import {
  activeReceipt,
  growthOutboxContext,
  hasRecentGrowthGaSession,
  requestAnalyticsReceipt,
} from '@/lib/growth/measurement-server';

const target = {
  slug: z.string().min(1).max(180).optional(),
  storyId: z.uuid().optional(),
  campaign: z.object({
    utm_source: z.string().max(16),
    utm_medium: z.string().max(16),
    utm_campaign: z.literal('story_share'),
    utm_id: z.string().regex(/^[a-f0-9]{12}$/),
    utm_content: z.string().max(16),
  }),
};

const input = z.discriminatedUnion('event', [
  z.object({ ...target, event: z.literal('open') }),
  z.object({
    ...target,
    event: z.literal('qualified'),
    visibleMsec: z.literal(10_000),
    interaction: z.enum(['scroll', 'navigation', 'page_turn']),
    reader: z.union([
      z.object({ chapter: z.number().int().positive() }),
      z.object({ premium: z.literal(true) }),
    ]),
  }),
]);

const noContent = () => new NextResponse(null, { status: 204 });

export async function POST(request: NextRequest) {
  const receiptId = requestAnalyticsReceipt(request);
  if (!receiptId) return noContent();
  const agent = request.headers.get('user-agent');
  if (!agent || /bot|crawl|spider|preview|headless|facebookexternalhit/i.test(agent))
    return noContent();
  if (request.headers.get('sec-fetch-site') === 'cross-site') return noContent();
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return noContent();
  const data = parsed.data;
  const { slug, storyId, campaign } = data;
  const share = storyShareFromCampaign(campaign);
  if (!share) return noContent();
  const { userId } = await auth();
  const author = userId ? await authorService.getAuthorByClerkId(userId) : undefined;
  if (userId && !author) return noContent();
  const authorId = author?.authorId;
  const now = new Date();
  const qualifying = data.event === 'qualified';
  const storyFields = {
    id: stories.storyId,
    owner: stories.authorId,
    status: stories.status,
    features: stories.features,
  };
  let story: { id: string; owner: string; status: string | null; features: unknown } | undefined;
  if (slug && share.scope === 'public') {
    [story] = await db
      .select(storyFields)
      .from(stories)
      .where(and(eq(stories.slug, slug), eq(stories.isPublic, true)));
  } else if (share.scope !== 'public' && (!qualifying || authorId)) {
    const reference = parseReaderLinkReference(request.cookies.get(readerLinkCookie)?.value);
    if (!reference || (storyId && storyId !== reference.storyId)) return noContent();
    const links = await db
      .select({
        ...storyFields,
        linkId: shareLinks.id,
        collaboratorId: storyCollaborators.userId,
      })
      .from(shareLinks)
      .innerJoin(stories, eq(stories.storyId, shareLinks.storyId))
      .leftJoin(
        storyCollaborators,
        authorId
          ? and(
              eq(storyCollaborators.storyId, stories.storyId),
              eq(storyCollaborators.userId, authorId),
            )
          : sql`false`,
      )
      .where(
        and(
          eq(shareLinks.storyId, reference.storyId),
          eq(shareLinks.revoked, false),
          gt(shareLinks.expiresAt, now),
          eq(shareLinks.accessLevel, share.scope === 'private_edit' ? 'edit' : 'view'),
        ),
      );
    const linkedStory = links.find(
      (link) => shareLinkFingerprint(link.linkId) === reference.fingerprint,
    );
    if (!linkedStory) return noContent();
    if (hasPremiumBookMarker(linkedStory.features)) {
      // Premium view links authorize the current reader without persisting a collaborator grant.
      if (
        share.scope !== 'private_view' ||
        linkedStory.status !== 'published' ||
        !getPublishedPremiumRevision(linkedStory.features)
      )
        return noContent();
    } else if (qualifying && !linkedStory.collaboratorId) {
      return noContent();
    }
    story = linkedStory;
  }
  if (!story || story.owner === authorId || analyticsReference(story.id) !== share.itemId)
    return noContent();
  const validStory = story;
  if (qualifying) {
    if ('premium' in data.reader) {
      if (validStory.status !== 'published' || !getPublishedPremiumRevision(validStory.features))
        return noContent();
    } else {
      if (hasPremiumBookMarker(validStory.features) || data.interaction === 'page_turn')
        return noContent();
      const [chapter] = await db
        .select({ id: chapters.id })
        .from(chapters)
        .where(
          and(eq(chapters.storyId, validStory.id), eq(chapters.chapterNumber, data.reader.chapter)),
        );
      if (!chapter) return noContent();
    }
  }

  await db.transaction(async (tx) => {
    if (qualifying && authorId)
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`share-recipient:${authorId}`}))`,
      );
    const receipt = await activeReceipt(tx, receiptId, qualifying ? 'update' : 'share');
    if (!receipt || (receipt.authorId && receipt.authorId !== authorId)) return;
    const context = { ...growthOutboxContext(receipt), authorId, occurredAt: now };
    const hasGaSession = hasRecentGrowthGaSession(receipt, now);
    if (!qualifying) {
      if (!hasGaSession) return;
      const sessionKey = createHash('sha256')
        .update(`${receipt.clientId}:${receipt.sessionId}:${validStory.id}`)
        .digest('hex');
      await tx
        .insert(analyticsOutbox)
        .values({
          ...context,
          eventName: 'story_share_open',
          dedupeKey: `growth:share_open:${sessionKey}`,
          params: storyShareEventParams(share),
        })
        .onConflictDoNothing();
      return;
    }
    const [opened] = await tx
      .insert(qualifiedShareOpens)
      .values({
        receiptId,
        storyId: validStory.id,
        authorId,
        method: share.method,
        scope: share.scope,
      })
      .onConflictDoNothing()
      .returning();
    if (!opened) return;
    await tx
      .update(analyticsAttributions)
      .set({
        storyShareItemId: share.itemId,
        storyShareMethod: share.method,
        storyShareScope: share.scope,
        storyShareTouchedAt: opened.openedAt,
        storyShareExpiresAt: new Date(opened.openedAt.getTime() + 30 * 24 * 60 * 60_000),
      })
      .where(eq(analyticsAttributions.attributionId, receiptId));
    if (!hasGaSession) return;
    await tx
      .insert(analyticsOutbox)
      .values({
        ...context,
        occurredAt: opened.openedAt,
        eventName: 'story_share_qualified_open',
        dedupeKey: `growth:qualified_open:${opened.openId}`,
        params: {
          schema_version: 2,
          reader_class: authorId ? 'account' : 'browser',
          ...storyShareEventParams(share),
        },
      })
      .onConflictDoNothing();
  });
  return noContent();
}
