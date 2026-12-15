import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { authors } from './authors';

export const trustpilotReviewPermissions = pgTable('trustpilot_review_permissions', {
  authorId: uuid('author_id')
    .primaryKey()
    .references(() => authors.authorId, { onDelete: 'cascade' }),
  consentId: uuid('consent_id').notNull(),
  policyVersion: text('policy_version').notNull(),
  emailDigest: text('email_digest').notNull(),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
});
