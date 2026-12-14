import { storyService } from '@/db/services';
import { db } from '@/db';
import { storyCollaborators } from '@/db/schema';
import { eq, and } from 'drizzle-orm';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';

export class AccessDeniedError extends Error {
  constructor(message = 'Access denied') {
    super(message);
    this.name = 'AccessDeniedError';
  }
}

/**
 * Ensures private ID-based access to a story. Owners and collaborators can view,
 * and only owners and editors can edit. Publication grants access through public routes.
 * Throws AccessDeniedError if not permitted or story absent.
 */
export async function ensureStoryIdAccess(
  storyId: string,
  requesterAuthorId: string,
  requiredPermission: 'view' | 'edit' = 'view',
) {
  const story = await storyService.getStoryById(storyId);
  if (!story) {
    throw new AccessDeniedError(); // Obscure existence
  }
  if (story.authorId === requesterAuthorId) return story;
  // Premium viewing links are checked on every request and grant no lasting collaborator access.
  if (hasPremiumBookMarker(story.features)) throw new AccessDeniedError();

  const [collaborator] = await db
    .select({ role: storyCollaborators.role })
    .from(storyCollaborators)
    .where(
      and(
        eq(storyCollaborators.storyId, storyId),
        eq(storyCollaborators.userId, requesterAuthorId),
      ),
    )
    .limit(1);
  if (collaborator && (requiredPermission === 'view' || collaborator.role === 'editor')) {
    return story;
  }

  throw new AccessDeniedError();
}
