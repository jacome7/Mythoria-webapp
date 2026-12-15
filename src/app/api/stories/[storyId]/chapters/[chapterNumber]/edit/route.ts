import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuthor } from '@/lib/auth';
import { ensureStoryIdAccess, AccessDeniedError } from '@/lib/authorization';
import { normalizeChapterHtml } from '@/lib/chapter-html';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';
import { chapterService, storyService } from '@/db/services';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ storyId: string; chapterNumber: string }> },
) {
  try {
    const author = await getCurrentAuthor();
    if (!author) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { storyId, chapterNumber } = await params;
    const chapterNum = parseInt(chapterNumber);

    try {
      const story = await ensureStoryIdAccess(storyId, author.authorId, 'edit');
      if (hasPremiumBookMarker(story.features)) {
        return NextResponse.json({ error: 'incompatible_book_features' }, { status: 422 });
      }
    } catch (e) {
      if (e instanceof AccessDeniedError) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      }
      throw e;
    }

    const { title, htmlContent, imageUri, imageThumbnailUri, audioUri } = await request.json();
    if (typeof htmlContent !== 'string') {
      return NextResponse.json({ error: 'Invalid chapter content' }, { status: 400 });
    }

    // Get current chapter to determine next version
    const currentChapter = await chapterService.getStoryChapter(storyId, chapterNum);
    if (!currentChapter) {
      return NextResponse.json({ error: 'Chapter not found' }, { status: 404 });
    }

    // Create new chapter version
    const newChapter = await chapterService.createChapter({
      storyId,
      authorId: author.authorId,
      chapterNumber: chapterNum,
      title,
      htmlContent: normalizeChapterHtml(htmlContent),
      imageUri,
      imageThumbnailUri,
      audioUri,
      version: currentChapter.version + 1,
    });

    // Update the story's updatedAt timestamp when a chapter is modified
    await storyService.updateStory(storyId, {
      updatedAt: new Date(),
    });

    return NextResponse.json({
      success: true,
      chapter: newChapter,
    });
  } catch (error) {
    console.error('Error saving chapter:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ storyId: string; chapterNumber: string }> },
) {
  try {
    const author = await getCurrentAuthor();
    if (!author) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { storyId, chapterNumber } = await params;
    const chapterNum = parseInt(chapterNumber);

    try {
      const story = await ensureStoryIdAccess(storyId, author.authorId, 'edit');
      if (hasPremiumBookMarker(story.features)) {
        return NextResponse.json({ error: 'incompatible_book_features' }, { status: 422 });
      }
    } catch (e) {
      if (e instanceof AccessDeniedError) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      }
      throw e;
    }

    const { version, direction } = await request.json();
    if (direction !== undefined && direction !== 'previous' && direction !== 'next') {
      return NextResponse.json({ error: 'Invalid chapter version direction' }, { status: 400 });
    }

    const storyChapters = await chapterService.getChaptersByStory(storyId);
    const versions = storyChapters
      .filter((chapter) => chapter.chapterNumber === chapterNum)
      .sort((a, b) => a.version - b.version);
    let targetChapter;
    if (direction === 'previous') {
      targetChapter = versions.findLast((chapter) => chapter.version < version);
    } else if (direction === 'next') {
      targetChapter = versions.find((chapter) => chapter.version > version);
    } else {
      targetChapter = versions.find((chapter) => chapter.version === version);
    }

    if (!targetChapter) {
      return NextResponse.json({ error: 'Chapter version not found' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      chapter: {
        id: targetChapter.id,
        chapterNumber: targetChapter.chapterNumber,
        title: targetChapter.title,
        imageUri: targetChapter.imageUri,
        imageThumbnailUri: targetChapter.imageThumbnailUri,
        htmlContent: targetChapter.htmlContent,
        audioUri: targetChapter.audioUri,
        version: targetChapter.version,
        hasPreviousVersion: versions.some((chapter) => chapter.version < targetChapter.version),
        hasNextVersion: versions.some((chapter) => chapter.version > targetChapter.version),
        createdAt: targetChapter.createdAt,
        updatedAt: targetChapter.updatedAt,
      },
    });
  } catch (error) {
    console.error('Error fetching chapter version:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
