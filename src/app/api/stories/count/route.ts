import { NextResponse } from 'next/server';
import { getCurrentAuthor } from '@/lib/auth';
import { db } from '@/db';
import { stories } from '@/db/schema';
import { eq, sql } from 'drizzle-orm';

export async function GET() {
  try {
    const author = await getCurrentAuthor();
    if (!author) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Retain the total for existing clients. Count only finished books as completed.
    const [result] = await db
      .select({
        count: sql<number>`count(*)`.mapWith(Number),
        completed: sql<number>`count(*) filter (where ${stories.status} = 'published')`.mapWith(
          Number,
        ),
        drafts: sql<number>`count(*) filter (where ${stories.status} = 'draft')`.mapWith(Number),
      })
      .from(stories)
      .where(eq(stories.authorId, author.authorId));
    return NextResponse.json(result ?? { count: 0, completed: 0, drafts: 0 });
  } catch (e) {
    console.error('Error counting stories', e);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
