import { directHttpError } from '@/lib/direct-payments/http';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { authorService, chapterService, storyService } from '@/db/services';
import { getDirectBalance } from '@/lib/direct-payments';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';

export async function POST(request: NextRequest) {
  try {
    // Check authentication
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    // Get the current user
    const author = await authorService.getAuthorByClerkId(userId);
    if (!author) {
      return NextResponse.json({ success: false, error: 'Author not found' }, { status: 404 });
    }

    // Parse request body
    const body = await request.json();
    const { storyId } = body;

    if (!storyId) {
      return NextResponse.json({ success: false, error: 'Story ID is required' }, { status: 400 });
    }

    // Get story details to know the chapter count
    const story = await storyService.getStoryById(storyId);
    if (!story) {
      return NextResponse.json({ success: false, error: 'Story not found' }, { status: 404 });
    }

    if (hasPremiumBookMarker(story.features)) {
      return NextResponse.json(
        { success: false, error: 'incompatible_book_features' },
        { status: 422 },
      );
    }
    {
      if (story.authorId !== author.authorId) {
        return NextResponse.json({ success: false, error: 'Story not found' }, { status: 404 });
      }
      const [chapters, balance] = await Promise.all([
        chapterService.getChapterTableOfContents(storyId),
        getDirectBalance(author.authorId),
      ]);
      const chapterCount = chapters.length;
      const freeEdits = Math.min(chapterCount, balance.freeTextEdits);
      return NextResponse.json({
        success: true,
        requiredUnits: chapterCount,
        canEdit: chapterCount > 0 && chapterCount <= freeEdits + balance.purchasedTextEdits,
        chapterCount,
        freeEdits,
        paidEdits: chapterCount - freeEdits,
        purchasedEdits: balance.purchasedTextEdits,
      });
    }
  } catch (error) {
    return directHttpError(error);
  }
}
