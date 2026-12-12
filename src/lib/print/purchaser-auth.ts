import { auth } from '@clerk/nextjs/server';
import { authorService } from '@/db/services';

export async function getPurchaserAuthorId(): Promise<string | null> {
  const { userId } = await auth();
  if (!userId) return null;
  const author = await authorService.getAuthorByClerkId(userId);
  return author?.authorId ?? null;
}
