import { and, eq, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  creditLedger,
  paymentReviews,
  productGenerationRequests,
  storyGenerationRequests,
  directEntitlementLedger,
} from '@/db/schema';
import type { DirectTransaction } from './entitlements';

// Old callbacks can arrive after opening. Only a proven matching reversal is settled.
export async function reviewLegacyFailure(
  tx: DirectTransaction,
  scope: 'story' | 'product',
  request: { authorId: string; storyId: string; runId: string; creditsSpent: number },
) {
  const { authorId, storyId, runId, creditsSpent } = request;
  const debit = scope + '_generation:' + runId;
  const reversal = scope + '_generation_refund:' + runId;
  const entries = await tx
    .select({
      key: creditLedger.idempotencyKey,
      amount: creditLedger.amount,
      type: creditLedger.creditEventType,
    })
    .from(creditLedger)
    .where(
      and(
        eq(creditLedger.authorId, authorId),
        eq(creditLedger.storyId, storyId),
        or(
          eq(creditLedger.idempotencyKey, reversal),
          scope === 'story'
            ? sql`starts_with(${creditLedger.idempotencyKey}, ${debit + ':'})`
            : eq(creditLedger.idempotencyKey, debit),
        ),
      ),
    );
  const debited = entries
    .filter((e) => e.amount < 0 && e.key !== reversal)
    .reduce((total, e) => total - e.amount, 0);
  const refund = entries.find((e) => e.key === reversal && e.type === 'refund');
  if (creditsSpent > 0 && debited === creditsSpent && refund?.amount === creditsSpent) return true;
  await tx
    .insert(paymentReviews)
    .values({
      key: debit,
      authorId,
      reason:
        debited === creditsSpent && creditsSpent > 0 && !refund
          ? 'unresolved_legacy_debit'
          : 'legacy_evidence_mismatch',
    })
    .onConflictDoNothing();
  return false;
}

export function lateFailureCandidates() {
  return sql` with opening as (select min(created_at) at_time from ${directEntitlementLedger} where product='legacy_migration' and action_id='registration' and kind='grant'),
 failures as (
 select 'story' scope,author_id,story_id,run_id,credits_spent,terminal_at from ${storyGenerationRequests}
 where direct_order_id is null and compensated_at is null and status in ('failed','blocked','cancelled','delivery_failed')
 union all
 select 'product',author_id,story_id,run_id,credits_spent,terminal_at from ${productGenerationRequests}
 where funding_source='credits' and compensated_at is null and status='failed')
`;
}
/** SGW can record terminal failures after dispatch without going through a WebApp queue callback. */
export async function reviewLateWorkflowFailures() {
  return db.transaction(async (tx) => {
    const result = await tx.execute<{
      scope: 'story' | 'product';
      authorId: string;
      storyId: string;
      runId: string;
      creditsSpent: number;
    }>(sql`
${lateFailureCandidates()}
 select scope,author_id as "authorId", story_id as "storyId", run_id as "runId",credits_spent as "creditsSpent"
 from failures,opening
 where terminal_at >= at_time and credits_spent>0 and not exists
 (select 1 from ${paymentReviews} where key=scope||'_generation:'||run_id::text)
 order by terminal_at limit 100`);
    for (const row of result.rows) {
      if (await reviewLegacyFailure(tx, row.scope, row)) {
        const table = row.scope === 'story' ? storyGenerationRequests : productGenerationRequests;
        // Record the existing reversal as settled, without issuing any money.
        await tx
          .update(table)
          .set({ compensatedAt: sql`terminal_at` })
          .where(and(eq(table.runId, row.runId), sql`compensated_at is null`));
      }
    }
    return result.rows.length;
  });
}
