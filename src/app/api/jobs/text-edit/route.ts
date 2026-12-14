import { NextRequest, NextResponse } from 'next/server';
import { sgwFetch } from '@/lib/sgw-client';
import { chapterJobAccessError } from '@/lib/premium-children-book/chapter-job-access';
import { isDirectPaymentsEnabled } from '@/lib/direct-payments';
import { startDirectEditJob } from '@/lib/direct-edit-jobs';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    if (isDirectPaymentsEnabled()) return await startDirectEditJob(request, body, 'text_edit');
    const error = await chapterJobAccessError(body?.storyId);
    if (error) return error;
    delete body.directJobId;

    // Forward the request to the story-generation-workflow service
    const response = await sgwFetch('/api/jobs/text-edit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json(
        { success: false, error: data.error || 'Failed to create text edit job' },
        { status: response.status },
      );
    }

    return NextResponse.json(data);
  } catch (error) {
    console.error('Error proxying text edit job request:', error);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
