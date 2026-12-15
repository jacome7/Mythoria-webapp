import { sql } from 'drizzle-orm';
import { authors, paymentReviews } from '@/db/schema';

// An external identity deletion gives no consent to move the balance or relink a new login.
export const accountAvailable =
  () => sql<boolean>`${authors.accountClosedAt} is null and ${authors.authorId} not in (
 select r.author_id from ${paymentReviews} r where r.reason='external_closure_review' and r.resolved_at is null
)`;
