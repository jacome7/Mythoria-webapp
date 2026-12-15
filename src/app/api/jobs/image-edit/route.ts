import { directHttpError } from '@/lib/direct-payments/http';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { authorService } from '@/db/services';
import { startDirectEditJob } from '@/lib/direct-edit-jobs';

// (Store moved to ../image-edit-store to avoid exporting non-route values from route module.)

export async function POST(request: NextRequest) {
  try {
    // Authenticate user
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const author = await authorService.getAuthorByClerkId(userId);
    if (!author) {
      return NextResponse.json({ success: false, error: 'Author not found' }, { status: 404 });
    }

    const body = await request.json();
    const { storyId, userRequest, imageUrl, userImageUri, convertToStyle } = body || {};

    if (!storyId) {
      return NextResponse.json({ success: false, error: 'Story ID is required' }, { status: 400 });
    }
    if (!imageUrl) {
      return NextResponse.json({ success: false, error: 'Image URL is required' }, { status: 400 });
    }
    // A userRequest (prompt) is normally required for standard edits. For style conversion
    // using a supplied user image (reference), we allow an empty prompt and inject a
    // lightweight default so downstream services still receive a non-empty string.
    let effectiveUserRequest = (typeof userRequest === 'string' ? userRequest : '').trim();
    const isStyleConversion = !!convertToStyle && !!userImageUri;
    if (!effectiveUserRequest && isStyleConversion) {
      effectiveUserRequest = 'Style conversion';
      body.userRequest = effectiveUserRequest; // mutate forwarded payload
    }
    if (!effectiveUserRequest) {
      return NextResponse.json(
        { success: false, error: 'User request is required' },
        { status: 400 },
      );
    }

    return await startDirectEditJob(request, body, 'image_edit');
  } catch (error) {
    return directHttpError(error);
  }
}
