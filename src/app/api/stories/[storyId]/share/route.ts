import { readAnalyticsConsentCookie } from '@/lib/analytics/consent-server';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { db } from '@/db';
import { analyticsOutbox, stories, shareLinks, storyCollaborators, authors } from '@/db/schema';
import { eq, and, or, gt } from 'drizzle-orm';
import { routing, isValidLocale } from '@/i18n/routing';
import { authorService, PublicStoryValidationError, storyService } from '@/db/services';
import { analyticsReference } from '@/lib/analytics/reference';
import { cookiesFromHeaders } from '@/lib/openai-ads/context';
import { analyticsPrivacyPaused } from '@/lib/analytics/destinations';
import {
  STORY_SHARE_METHODS,
  STORY_SHARE_SCOPES,
  storyShareEventParams,
} from '@/lib/analytics/story-share';
import {
  activeReceipt,
  growthOutboxContext,
  hasRecentGrowthGaSession,
  requestAnalyticsReceipt,
} from '@/lib/growth/measurement-server';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';
import { z } from 'zod';

const shareSettingsHeaders = { 'Cache-Control': 'private, no-store' };
const uuid = z.uuid();

const actionInput = z.object({
  actionId: uuid,
  method: z.enum(STORY_SHARE_METHODS),
  scope: z.enum(STORY_SHARE_SCOPES),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ storyId: string }> },
) {
  const noContent = () => new NextResponse(null, { status: 204 });
  const receiptId = requestAnalyticsReceipt(request);
  if (!receiptId || request.headers.get('sec-fetch-site') === 'cross-site') return noContent();
  const { storyId } = await context.params;
  const parsed = actionInput.safeParse(await request.json().catch(() => null));
  if (!uuid.safeParse(storyId).success || !parsed.success) return noContent();
  const { actionId, method, scope } = parsed.data;
  const { userId } = await auth();
  const author = userId ? await authorService.getAuthorByClerkId(userId) : undefined;
  if (!author) return noContent();
  const authorId = author.authorId;
  const [story] = await db
    .select({ authorId: stories.authorId, features: stories.features })
    .from(stories)
    .leftJoin(storyCollaborators, eq(storyCollaborators.storyId, stories.storyId))
    .where(
      and(
        eq(stories.storyId, storyId),
        scope === 'public' ? eq(stories.isPublic, true) : undefined,
        or(
          eq(stories.authorId, authorId),
          and(eq(storyCollaborators.userId, authorId), eq(storyCollaborators.role, 'editor')),
        ),
      ),
    )
    .limit(1);
  if (
    !story ||
    (hasPremiumBookMarker(story.features) &&
      (story.authorId !== authorId || scope === 'private_edit'))
  )
    return noContent();
  if (scope !== 'public') {
    const [activeLink] = await db
      .select({ id: shareLinks.id })
      .from(shareLinks)
      .where(
        and(
          eq(shareLinks.storyId, storyId),
          eq(shareLinks.accessLevel, scope === 'private_edit' ? 'edit' : 'view'),
          eq(shareLinks.revoked, false),
          gt(shareLinks.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (!activeLink) return noContent();
  }
  await db.transaction(async (tx) => {
    const receipt = await activeReceipt(tx, receiptId);
    const occurredAt = new Date();
    if (
      !receipt ||
      (receipt.authorId && receipt.authorId !== authorId) ||
      !hasRecentGrowthGaSession(receipt, occurredAt)
    )
      return;
    const itemId = analyticsReference(storyId);
    await tx
      .insert(analyticsOutbox)
      .values({
        ...growthOutboxContext(receipt),
        authorId,
        occurredAt,
        eventName: 'share',
        dedupeKey: `growth:share_action:${actionId}`,
        params: {
          method,
          content_type: 'story',
          item_id: itemId,
          ...storyShareEventParams({ itemId, method, scope }),
        },
      })
      .onConflictDoNothing();
  });
  return noContent();
}

// Helper function to get locale and translations
function shareAnalyticsReference(request: Request, storyId: string) {
  return !analyticsPrivacyPaused() &&
    readAnalyticsConsentCookie(cookiesFromHeaders(request.headers).get(CONSENT_COOKIE_NAME)?.value)
    ? { storyRef: analyticsReference(storyId) }
    : {};
}

async function getTranslations(request: Request) {
  const acceptLanguage = request.headers.get('accept-language') || '';
  const locale =
    request.headers.get('x-locale') ||
    acceptLanguage.split(',')[0]?.split('-').slice(0, 2).join('-') ||
    routing.defaultLocale;

  const validLocale = locale && isValidLocale(locale) ? locale : routing.defaultLocale;

  try {
    const messages = await import(`@/messages/${validLocale}/MyStoriesPage.json`);
    return {
      locale: validLocale,
      t: (key: string) => {
        const keys = key.split('.');
        let value = messages.default;
        for (const k of keys) {
          value = value[k];
          if (value === undefined) return key;
        }
        return value;
      },
    };
  } catch (error) {
    // Fallback to default locale if locale-specific messages fail to load
    console.warn('Failed to load locale-specific messages, falling back to default locale:', error);
    const messages = await import(`@/messages/${routing.defaultLocale}/MyStoriesPage.json`);
    return {
      locale: routing.defaultLocale,
      t: (key: string) => {
        const keys = key.split('.');
        let value = messages.default;
        for (const k of keys) {
          value = value[k];
          if (value === undefined) return key;
        }
        return value;
      },
    };
  }
}

export async function POST(request: Request, context: { params: Promise<{ storyId: string }> }) {
  try {
    const { userId } = await auth();
    const { t } = await getTranslations(request);
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { storyId } = await context.params;

    // Validate storyId
    if (!storyId || storyId === 'undefined') {
      return NextResponse.json({ error: 'Invalid story ID' }, { status: 400 });
    }

    const body = await request.json();
    const { allowEdit, makePublic, expiresInDays = 30 } = body;

    // Get the current user's author record
    const author = await authorService.getAuthorByClerkId(userId);
    if (!author) {
      return NextResponse.json({ error: 'Author not found' }, { status: 404 });
    }

    const story = await db
      .select({
        storyId: stories.storyId,
        authorId: stories.authorId,
        title: stories.title,
        isPublic: stories.isPublic,
        slug: stories.slug,
        features: stories.features,
        status: stories.status,
      })
      .from(stories)
      .leftJoin(storyCollaborators, eq(storyCollaborators.storyId, stories.storyId))
      .where(
        and(
          eq(stories.storyId, storyId),
          or(
            // User is the story owner
            eq(stories.authorId, author.authorId),
            // User is a collaborator with edit permissions
            and(
              eq(storyCollaborators.userId, author.authorId),
              eq(storyCollaborators.role, 'editor'),
            ),
          ),
        ),
      )
      .limit(1);

    if (!story.length) {
      return NextResponse.json({ error: 'Story not found or access denied' }, { status: 404 });
    }

    const storyData = story[0];
    if (hasPremiumBookMarker(storyData.features)) {
      if (storyData.authorId !== author.authorId) {
        return NextResponse.json({ error: 'Story not found or access denied' }, { status: 404 });
      }
      if (storyData.status !== 'published' || allowEdit) {
        return NextResponse.json({ error: 'incompatible_book_features' }, { status: 422 });
      }
    }

    // Handle public sharing
    if (makePublic) {
      const published = await storyService.setPublicVisibility(storyId, author.authorId, true);
      if (!published?.slug) {
        return NextResponse.json({ error: 'Story not found or access denied' }, { status: 404 });
      }

      return NextResponse.json({
        success: true,
        linkType: 'public',
        url: `/p/${published.slug}`,
        ...shareAnalyticsReference(request, storyId),
        message: t('sharing.publicAccessible'),
      });
    }

    // Handle making story private (when makePublic is false but story was previously public)
    if (makePublic === false && storyData.isPublic) {
      await db
        .update(stories)
        .set({
          isPublic: false,
          updatedAt: new Date(),
        })
        .where(eq(stories.storyId, storyId));

      return NextResponse.json({
        success: true,
        linkType: 'private',
        url: '',
        ...shareAnalyticsReference(request, storyId),
        message: t('sharing.nowPrivate'),
      });
    } // Handle private sharing
    const accessLevel = allowEdit ? 'edit' : 'view';
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + expiresInDays);
    const shareLink = await db
      .insert(shareLinks)
      .values({
        storyId,
        accessLevel,
        expiresAt: expiresAt,
        revoked: false,
      })
      .returning();

    const shareToken = shareLink[0].id;
    const shareUrl = allowEdit ? `/s/${shareToken}/edit` : `/s/${shareToken}`;
    return NextResponse.json({
      success: true,
      linkType: 'private',
      url: shareUrl,
      ...shareAnalyticsReference(request, storyId),
      token: shareToken,
      accessLevel,
      expiresAt: expiresAt.toISOString(),
      message: `Private ${accessLevel} link created`,
    });
  } catch (error) {
    if (error instanceof PublicStoryValidationError) {
      return NextResponse.json(
        { error: error.code, missing: error.missing, message: error.message },
        { status: 422 },
      );
    }
    console.error('Error creating share link', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
    return NextResponse.json({ error: 'Failed to create share link' }, { status: 500 });
  }
}

export async function GET(request: Request, context: { params: Promise<{ storyId: string }> }) {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { storyId } = await context.params;

    if (!uuid.safeParse(storyId).success) {
      return NextResponse.json({ error: 'Invalid story ID' }, { status: 400 });
    }

    // First get the current user's authorId
    const currentUser = await db
      .select({ authorId: authors.authorId })
      .from(authors)
      .where(eq(authors.clerkUserId, userId))
      .limit(1);

    if (!currentUser.length) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const currentAuthorId = currentUser[0].authorId;

    // Check if user owns the story or is a collaborator with edit permissions
    const story = await db
      .select({ storyId: stories.storyId, authorId: stories.authorId, features: stories.features })
      .from(stories)
      .leftJoin(storyCollaborators, eq(storyCollaborators.storyId, stories.storyId))
      .where(
        and(
          eq(stories.storyId, storyId),
          or(
            eq(stories.authorId, currentAuthorId),
            and(
              eq(storyCollaborators.userId, currentAuthorId),
              eq(storyCollaborators.role, 'editor'),
            ),
          ),
        ),
      )
      .limit(1);

    if (
      !story.length ||
      (hasPremiumBookMarker(story[0].features) && story[0].authorId !== currentAuthorId)
    ) {
      return NextResponse.json({ error: 'Story not found or access denied' }, { status: 404 });
    }

    // Editors can still retrieve the consent-gated sharing reference. Private
    // link IDs are bearer tokens and listing them is reserved for the owner.
    const canManagePrivateLinks = story[0].authorId === currentAuthorId;
    if (!canManagePrivateLinks) {
      return NextResponse.json(
        {
          success: true,
          canManagePrivateLinks,
          shareLinks: [],
          ...shareAnalyticsReference(request, storyId),
        },
        { headers: shareSettingsHeaders },
      );
    }

    // Get all active share links for this story.
    const links = await db
      .select()
      .from(shareLinks)
      .where(
        and(
          eq(shareLinks.storyId, storyId),
          eq(shareLinks.revoked, false),
          gt(shareLinks.expiresAt, new Date()),
        ),
      )
      .orderBy(shareLinks.createdAt);

    return NextResponse.json(
      {
        success: true,
        canManagePrivateLinks,
        shareLinks: links,
        ...shareAnalyticsReference(request, storyId),
      },
      { headers: shareSettingsHeaders },
    );
  } catch (error) {
    console.error('Error fetching share links', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
    return NextResponse.json({ error: 'Failed to fetch share links' }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ storyId: string }> }) {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { storyId } = await context.params;

    if (!uuid.safeParse(storyId).success) {
      return NextResponse.json({ error: 'Invalid story ID' }, { status: 400 });
    }

    const { searchParams } = new URL(request.url);
    const body = await request.json().catch(() => undefined);
    // The modal keeps the private token out of the management request URL.
    // Retain the query form for existing API callers.
    const linkId = body?.linkId ?? searchParams.get('linkId');
    const revokeAll = searchParams.get('revokeAll') === 'true';

    // First get the current user's authorId
    const currentUser = await db
      .select({ authorId: authors.authorId })
      .from(authors)
      .where(eq(authors.clerkUserId, userId))
      .limit(1);

    if (!currentUser.length) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const currentAuthorId = currentUser[0].authorId;

    const story = await db
      .select({ storyId: stories.storyId })
      .from(stories)
      .where(and(eq(stories.storyId, storyId), eq(stories.authorId, currentAuthorId)))
      .limit(1);

    if (!story.length) {
      return NextResponse.json({ error: 'Story not found or access denied' }, { status: 404 });
    }

    if (revokeAll) {
      // Revoke all share links for this story
      await db
        .update(shareLinks)
        .set({
          revoked: true,
          updatedAt: new Date(),
        })
        .where(eq(shareLinks.storyId, storyId));

      return NextResponse.json({
        success: true,
        message: 'All share links revoked',
      });
    }

    const link = uuid.safeParse(linkId);
    if (!link.success) {
      return NextResponse.json(
        { error: 'A valid linkId or revokeAll is required' },
        { status: 400 },
      );
    }

    // Both story and link must match; repeating the request leaves the link revoked.
    await db
      .update(shareLinks)
      .set({
        revoked: true,
        updatedAt: new Date(),
      })
      .where(and(eq(shareLinks.id, link.data), eq(shareLinks.storyId, storyId)));

    return NextResponse.json({
      success: true,
      message: 'Share link revoked',
    });
  } catch (error) {
    // Database errors can include the private token in their query parameters.
    console.error('Error revoking share link', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
    return NextResponse.json({ error: 'Failed to revoke share link' }, { status: 500 });
  }
}
