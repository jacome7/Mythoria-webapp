import { directHttpError } from '@/lib/direct-payments/http';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { authorService } from '@/db/services';
import { startDirectEditJob } from '@/lib/direct-edit-jobs';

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
    const { storyId, chapterNumber, userRequest, scope } = body;

    // Validate required fields
    if (!storyId) {
      return NextResponse.json({ success: false, error: 'Story ID is required' }, { status: 400 });
    }
    if (!userRequest || typeof userRequest !== 'string') {
      return NextResponse.json(
        { success: false, error: 'User request is required' },
        { status: 400 },
      );
    }

    if (userRequest.length > 2000) {
      return NextResponse.json(
        { success: false, error: 'Request must be 2000 characters or less' },
        { status: 400 },
      );
    }

    // Validate scope if provided
    if (scope && !['chapter', 'story'].includes(scope)) {
      return NextResponse.json(
        { success: false, error: 'Scope must be "chapter" or "story"' },
        { status: 400 },
      );
    }

    return await startDirectEditJob(
      request,
      { ...body, scope: scope ?? (chapterNumber ? 'chapter' : 'story') },
      'text_edit',
    );
  } catch (error) {
    return directHttpError(error);
  }
}
