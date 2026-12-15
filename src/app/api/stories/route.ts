import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/db';
import { storyService } from '@/db/services';
import { getCurrentAuthor } from '@/lib/auth';
import { linkReferralFromRequest } from '@/lib/referrals/http';
import { resolveAdContextSafely } from '@/lib/openai-ads/context';
import { conversions } from '@/lib/openai-ads/events';
import { enqueueAdConversion } from '@/lib/openai-ads/outbox';

const publicCountTtlMs = 60_000;
const publicCountHeaders = { 'Cache-Control': 'no-store' };
let cachedPublicCount: { count: number; expiresAt: number } | undefined;
let publicCountRequest: Promise<number> | undefined;

async function getPublicCount() {
  if (cachedPublicCount && Date.now() < cachedPublicCount.expiresAt) {
    return cachedPublicCount.count;
  }

  publicCountRequest ??= storyService
    .getTotalStoriesCount()
    .then((count) => {
      cachedPublicCount = { count, expiresAt: Date.now() + publicCountTtlMs };
      return count;
    })
    .finally(() => {
      publicCountRequest = undefined;
    });
  return publicCountRequest;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action');

  if (action === 'count') {
    try {
      const count = await getPublicCount();
      return NextResponse.json({ count }, { headers: publicCountHeaders });
    } catch (error) {
      console.error('Error fetching total stories count:', error);
      return NextResponse.json(
        { error: 'Failed to fetch total stories count' },
        { status: 500, headers: publicCountHeaders },
      );
    }
  }

  // Original functionality to get published stories
  try {
    const stories = await storyService.getPublishedStories();
    return NextResponse.json({ stories });
  } catch (error) {
    console.error('Error fetching stories:', error);
    return NextResponse.json({ error: 'Failed to fetch stories' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const author = await getCurrentAuthor();
    if (!author) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    await linkReferralFromRequest(request, author.authorId);
    const {
      title,
      plotDescription,
      storyLanguage,
      synopsis,
      customAuthor,
      dedicationMessage,
      status,
    } = await request.json();

    if (!title) {
      return NextResponse.json({ error: 'Title is required' }, { status: 400 });
    }

    // Force newly created stories without real content to start as 'temporary' unless explicitly overridden.
    const initialStatus =
      status === 'draft' || status === 'writing' || status === 'published' ? status : 'temporary';

    const story = await storyService.createStory({
      title,
      authorId: author.authorId,
      plotDescription,
      storyLanguage,
      synopsis,
      customAuthor,
      dedicationMessage,
      status: initialStatus,
    });
    const conversion = conversions.storyCreationStarted(story.storyId);
    await enqueueAdConversion(db, {
      conversion,
      authorId: author.authorId,
      adContext: await resolveAdContextSafely({
        headers: request.headers,
        cookies: request.cookies,
        authorId: author.authorId,
      }),
    });
    return NextResponse.json({ story, adEventId: conversion.eventId }, { status: 201 });
  } catch (error) {
    console.error('Error creating story:', error);
    return NextResponse.json({ error: 'Failed to create story' }, { status: 500 });
  }
}
