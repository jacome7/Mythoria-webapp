import { NextResponse } from 'next/server';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';
import { readAnalyticsConsentCookie } from '@/lib/analytics/consent-server';
import { analyticsPrivacyPaused } from '@/lib/analytics/destinations';
import { readerLinkCookie, readerLinkReference } from '@/lib/analytics/story-share-link';
import { cookiesFromHeaders } from '@/lib/openai-ads/context';
import { auth, currentUser } from '@clerk/nextjs/server';
import { db } from '@/db';
import { stories, shareLinks, storyCollaborators, authors } from '@/db/schema';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { authorService } from '@/db/services';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';
import { toPremiumBookReaderData } from '@/lib/premium-children-book/reader';
import { loadPublishedPremiumBook } from '@/lib/premium-children-book/storage';
import {
  getCurrentPremiumAudiobook,
  getPremiumAudioMetadata,
} from '@/lib/premium-children-book/audiobook';

const tokenSchema = z.guid();

function withQualifiedReaderLink(
  response: NextResponse,
  request: Request,
  token: string,
  storyId: string,
  eligible: boolean,
  maxAge = 30 * 60,
) {
  if (
    eligible &&
    !analyticsPrivacyPaused() &&
    new URL(request.url).searchParams.get('utm_campaign') === 'story_share' &&
    readAnalyticsConsentCookie(cookiesFromHeaders(request.headers).get(CONSENT_COOKIE_NAME)?.value)
  ) {
    response.cookies.set(readerLinkCookie, readerLinkReference(storyId, token), {
      maxAge,
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/api/analytics/qualified-share',
    });
  }
  return response;
}

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await context.params;
    if (!tokenSchema.safeParse(token).success) {
      return NextResponse.json({ error: 'Share link not found' }, { status: 404 });
    }
    const { userId } = await auth();

    // Find the share link
    const shareLink = await db
      .select({
        id: shareLinks.id,
        storyId: shareLinks.storyId,
        accessLevel: shareLinks.accessLevel,
        expiresAt: shareLinks.expiresAt,
        revoked: shareLinks.revoked,
        features: stories.features,
        storyStatus: stories.status,
        story: {
          storyId: stories.storyId,
          title: stories.title,
          synopsis: stories.synopsis,
          audiobookUri: stories.audiobookUri,
          targetAudience: stories.targetAudience,
          graphicalStyle: stories.graphicalStyle,
          coverUri: stories.coverUri,
          createdAt: stories.createdAt,
          authorId: stories.authorId,
        },
        author: {
          displayName: authors.displayName,
        },
      })
      .from(shareLinks)
      .leftJoin(stories, eq(stories.storyId, shareLinks.storyId))
      .leftJoin(authors, eq(authors.authorId, stories.authorId))
      .where(eq(shareLinks.id, token))
      .limit(1);

    if (!shareLink.length) {
      return NextResponse.json({ error: 'Share link not found' }, { status: 404 });
    }

    const link = shareLink[0];
    const isPremiumBook = hasPremiumBookMarker(link.features);

    // Check if link is expired or revoked
    if (link.revoked || new Date(link.expiresAt) < new Date()) {
      return NextResponse.json(
        { error: 'Share link has expired or been revoked' },
        { status: 410 },
      );
    }
    if (!link.story || (isPremiumBook && link.storyStatus !== 'published')) {
      return NextResponse.json({ error: 'Story not found' }, { status: 404 });
    }

    // For edit and view links, authentication is required
    if ((link.accessLevel === 'edit' || link.accessLevel === 'view') && !userId) {
      const response = NextResponse.json(
        {
          success: false,
          requiresAuth: true,
          storyPreview: {
            title: link.story?.title || 'Untitled Story',
            synopsis: link.story?.synopsis || '',
            authorName: link.author?.displayName || 'Unknown Author',
            coverUri: isPremiumBook ? undefined : link.story?.coverUri || undefined,
            targetAudience: link.story?.targetAudience || undefined,
            graphicalStyle: link.story?.graphicalStyle || undefined,
          },
          accessLevel: link.accessLevel,
        },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } },
      );
      return withQualifiedReaderLink(
        response,
        request,
        token,
        link.storyId,
        !isPremiumBook || link.accessLevel === 'view',
        120,
      );
    }

    if (isPremiumBook && link.story) {
      const book = await loadPublishedPremiumBook(link.storyId, link.story.authorId, link.features);
      if (!book) return NextResponse.json({ error: 'Story unavailable' }, { status: 503 });
      const audio = getCurrentPremiumAudiobook(
        link.storyId,
        link.features,
        link.story.audiobookUri,
      );
      const response = NextResponse.json(
        {
          success: true,
          storyId: book.storyId,
          premiumBook: toPremiumBookReaderData(book, { shareToken: token }),
          premiumAudio: getPremiumAudioMetadata(audio),
        },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
      return withQualifiedReaderLink(
        response,
        request,
        token,
        link.storyId,
        Boolean(userId) && link.accessLevel === 'view',
      );
    }

    // Get current user's author ID for collaborator management
    let currentAuthorId: string | null = null;

    if (userId) {
      // First try to find existing user
      const existingAuthor = await db
        .select()
        .from(authors)
        .where(eq(authors.clerkUserId, userId))
        .limit(1);

      if (!existingAuthor.length) {
        // User doesn't exist in authors table, create them or update existing with new clerkUserId
        try {
          // Get user details from Clerk
          const clerkUser = await currentUser();
          if (!clerkUser) {
            return NextResponse.json({ error: 'Unable to get user details' }, { status: 401 });
          }

          // Use syncUserOnSignIn which handles both creation and updating existing users
          const author = await authorService.syncUserOnSignIn({
            id: userId,
            emailAddresses:
              clerkUser.emailAddresses?.map((email) => ({
                id: email.id,
                emailAddress: email.emailAddress,
              })) || [],
            primaryEmailAddressId: clerkUser.primaryEmailAddressId,
            phoneNumbers:
              clerkUser.phoneNumbers?.map((phone) => ({
                id: phone.id,
                phoneNumber: phone.phoneNumber,
              })) || [],
            primaryPhoneNumberId: clerkUser.primaryPhoneNumberId,
            firstName: clerkUser.firstName,
            lastName: clerkUser.lastName,
            username: clerkUser.username,
          });

          currentAuthorId = author.authorId;
        } catch (error) {
          console.error('Failed to create or update author for shared link access', {
            errorType: error instanceof Error ? error.name : 'UnknownError',
          });
          return NextResponse.json({ error: 'Failed to create user account' }, { status: 500 });
        }
      } else {
        currentAuthorId = existingAuthor[0].authorId;
      }
    }

    if (currentAuthorId) {
      const membership = { storyId: link.storyId, userId: currentAuthorId };
      const target = [storyCollaborators.storyId, storyCollaborators.userId];
      if (link.accessLevel === 'edit') {
        await db
          .insert(storyCollaborators)
          .values({ ...membership, role: 'editor' })
          .onConflictDoUpdate({
            target,
            set: { role: 'editor' },
            setWhere: eq(storyCollaborators.role, 'viewer'),
          });
      } else {
        await db
          .insert(storyCollaborators)
          .values({ ...membership, role: 'viewer' })
          .onConflictDoNothing({ target });
      }
    }

    // Use the canonical read route so downstream code doesn't mis-route.
    const response = NextResponse.json(
      {
        success: true,
        story: link.story,
        author: link.author,
        accessLevel: link.accessLevel,
        redirectUrl: `/stories/read/${link.storyId}${link.accessLevel === 'edit' ? '?mode=edit' : ''}`,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
    return withQualifiedReaderLink(
      response,
      request,
      token,
      link.storyId,
      Boolean(currentAuthorId),
    );
  } catch (error) {
    console.error('Error accessing shared story', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
    return NextResponse.json({ error: 'Failed to access shared story' }, { status: 500 });
  }
}
