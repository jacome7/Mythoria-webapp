import { directHttpError } from '@/lib/direct-payments/http';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@clerk/nextjs/server';
import { authorService } from '@/db/services';
import { getDirectBalance } from '@/lib/direct-payments';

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
    const { action, storyId } = body;

    // Validate required fields
    if (!action || !['textEdit', 'imageEdit'].includes(action)) {
      return NextResponse.json(
        { success: false, error: 'Invalid action. Must be "textEdit" or "imageEdit"' },
        { status: 400 },
      );
    }

    if (!storyId) {
      return NextResponse.json({ success: false, error: 'Story ID is required' }, { status: 400 });
    }

    {
      const balance = await getDirectBalance(author.authorId);
      const image = action === 'imageEdit';
      const freeEdits = image ? balance.freeImageEdits : balance.freeTextEdits;
      const purchasedEdits = image ? balance.purchasedImageEdits : balance.purchasedTextEdits;
      return NextResponse.json({
        success: true,
        requiredUnits: 1,
        canEdit: freeEdits + purchasedEdits > 0,
        isFree: freeEdits > 0,
        freeEdits,
        purchasedEdits,
      });
    }
  } catch (error) {
    return directHttpError(error);
  }
}
