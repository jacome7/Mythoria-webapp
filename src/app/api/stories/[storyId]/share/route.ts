import { readAnalyticsConsentCookie } from '@/lib/analytics/consent-server';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';
import { NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { db } from '@/db';
import { stories, shareLinks, storyCollaborators, authors } from '@/db/schema';
import { eq, and, or, gt } from 'drizzle-orm';
import { routing, isValidLocale } from '@/i18n/routing';
import { authorService, PublicStoryValidationError, storyService } from '@/db/services';
import { analyticsReference } from '@/lib/analytics/reference';
import { cookiesFromHeaders, resolveAdContextSafely } from '@/lib/openai-ads/context';
import { conversions, type OpenAiConversion } from '@/lib/openai-ads/events';
import { enqueueAdConversion } from '@/lib/openai-ads/outbox';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';
import { z } from 'zod';

const shareSettingsHeaders = { 'Cache-Control': 'private, no-store' };
const uuid = z.uuid();

/** Enqueues the OpenAI Ads `story_shared` conversion; never throws. */
async function enqueueStoryShared(
  request: Request,
  authorId: string,
  conversion: OpenAiConversion,
): Promise<void> {
  await enqueueAdConversion(db, {
    conversion,
    authorId,
    adContext: await resolveAdContextSafely({
      headers: request.headers,
      cookies: cookiesFromHeaders(request.headers),
      authorId,
    }),
  });
}

// Helper function to get locale and translations
function shareAnalyticsReference(request: Request, storyId: string) {
  return readAnalyticsConsentCookie(
    cookiesFromHeaders(request.headers).get(CONSENT_COOKIE_NAME)?.value,
  )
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
  console.log('[Share API] POST request received');
  try {
    const { userId } = await auth();
    const { t } = await getTranslations(request);
    console.log('[Share API] User ID:', userId);
    if (!userId) {
      console.log('[Share API] No user ID, returning 401');
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { storyId } = await context.params;
    console.log('[Share API] Story ID:', storyId);
    console.log('[Share API] Context params:', context.params);

    // Validate storyId
    if (!storyId || storyId === 'undefined') {
      console.log('[Share API] Invalid story ID');
      return NextResponse.json({ error: 'Invalid story ID' }, { status: 400 });
    }

    const body = await request.json();
    console.log('[Share API] Request body:', body);
    const { allowEdit, makePublic, expiresInDays = 30 } = body; // Check if user owns the story or is a collaborator with edit permissions
    console.log('[Share API] Checking story ownership...');

    // Get the current user's author record
    const author = await authorService.getAuthorByClerkId(userId);
    if (!author) {
      console.log('[Share API] Author not found');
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
      console.log('[Share API] Story not found or access denied');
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

      // One stable id per story: repeated public toggles deduplicate.
      const adConversion = conversions.storyShared(`${storyId}_public`, 'public');
      await enqueueStoryShared(request, author.authorId, adConversion);

      return NextResponse.json({
        success: true,
        linkType: 'public',
        url: `/p/${published.slug}`,
        ...shareAnalyticsReference(request, storyId),
        message: t('sharing.publicAccessible'),
        adEventId: adConversion.eventId,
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
    // The share link id is a bearer token: only its opaque reference may reach OpenAI.
    const adConversion = conversions.storyShared(
      analyticsReference(shareToken),
      allowEdit ? 'private_edit' : 'private_view',
    );
    await enqueueStoryShared(request, author.authorId, adConversion);
    return NextResponse.json({
      success: true,
      linkType: 'private',
      url: shareUrl,
      ...shareAnalyticsReference(request, storyId),
      token: shareToken,
      accessLevel,
      expiresAt: expiresAt.toISOString(),
      message: `Private ${accessLevel} link created`,
      adEventId: adConversion.eventId,
    });
  } catch (error) {
    if (error instanceof PublicStoryValidationError) {
      return NextResponse.json(
        { error: error.code, missing: error.missing, message: error.message },
        { status: 422 },
      );
    }
    console.error('Error creating share link:', error);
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
    console.error('Error fetching share links:', error);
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
