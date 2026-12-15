import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  authors,
  stories,
  storyGenerationRequests as runs,
  trustpilotReviewPermissions as permissions,
} from '@/db/schema';
import { accountAvailable } from '@/lib/direct-payments/account';
import { notificationFetch } from '@/lib/notification-client';
import { getTrustpilotConfig } from './config';

const policyVersion = 'trustpilot-v1';
// The worker may transfer data starting at this exact instant, never before it.
const invitationDelayMs = 7 * 86_400_000;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
type Grant = typeof permissions.$inferSelect;
type Change = { granted: boolean; revision: string };

function snapshot(authorId: string, emailDigest: string, grant?: Grant) {
  const granted =
    !!grant &&
    !grant.revokedAt &&
    grant.emailDigest === emailDigest &&
    grant.policyVersion === policyVersion;
  // Bind the form to the account, address and exact grant the user saw.
  const revision = digest(
    [authorId, emailDigest, policyVersion, grant?.consentId, grant?.revokedAt?.toISOString()].join(
      '|',
    ),
  );
  return { granted, revision };
}

export async function cancelInvitation(authorId: string, consentId: string) {
  // The committed revocation remains authoritative even if the notification service is offline.
  // Its independent reconciliation job also catches closure and changes of address.
  try {
    const response = await notificationFetch('/internal/trustpilot/review-invitations/cancel', {
      method: 'POST',
      cache: 'no-store',
      signal: AbortSignal.timeout(3500),
      body: JSON.stringify({ authorId, consentId }),
    });
    if (!response.ok || !(await response.json()).success) throw new Error();
  } catch {
    console.warn('Trustpilot withdrawal pending reconciliation');
  }
}

export async function invitationPreference(
  userId: string,
  storyId?: string,
  change?: Change,
  verifiedEmail?: string,
) {
  const result = await db.transaction(async (tx) => {
    const authorQuery = tx
      .select({ authorId: authors.authorId, email: authors.email })
      .from(authors)
      .where(and(eq(authors.clerkUserId, userId), accountAvailable()))
      .limit(1);
    const [author] = await (change ? authorQuery.for('update') : authorQuery);
    if (!author) return { status: 401 };
    const { authorId } = author;
    const emailDigest = digest(author.email.trim().toLowerCase());
    if (
      change?.granted &&
      author.email.trim().toLowerCase() !== verifiedEmail?.trim().toLowerCase()
    )
      return { status: 409 };
    const [grant] = await tx.select().from(permissions).where(eq(permissions.authorId, authorId));
    const current = snapshot(authorId, emailDigest, grant);
    const cutoff = Date.parse(process.env.TRUSTPILOT_INVITATIONS_START_AT ?? '');
    let grantTime: Date | undefined;
    if (getTrustpilotConfig().invitations && Number.isFinite(cutoff)) {
      // Apply the window only AFTER finding the first experience. Never backfill an older customer.
      const [first] = await tx
        .select({ storyId: runs.storyId, terminalAt: runs.terminalAt, orderId: runs.directOrderId })
        .from(runs)
        .innerJoin(
          stories,
          and(eq(stories.storyId, runs.storyId), eq(stories.authorId, runs.authorId)),
        )
        .where(
          and(
            eq(runs.authorId, authorId),
            isNotNull(runs.terminalAt),
            inArray(runs.status, ['completed', 'failed', 'blocked', 'delivery_failed']),
            sql`${runs.idempotencyKey} not like '%:story-restart:%'`,
            sql`${stories.features}->>'isCopy' is distinct from 'true'`,
            sql`${stories.features}->'premiumBook'->>'readingProof' is distinct from 'true'`,
          ),
        )
        .orderBy(asc(runs.terminalAt), asc(runs.runId))
        .limit(1);
      const ended = first?.terminalAt?.getTime();
      const now = Date.now();
      if (
        !!first?.orderId &&
        !!ended &&
        ended >= cutoff &&
        ended <= now &&
        now < ended + invitationDelayMs &&
        (!storyId || storyId === first.storyId)
      )
        grantTime = new Date(now);
    }
    const available = !!grantTime;
    if (!change)
      return {
        status: 200,
        body: available || (!storyId && current.granted) ? { ...current, available } : null,
      };
    if (change.revision !== current.revision) return { status: 409 };
    if (change.granted === current.granted) return { status: 200, body: { ...current, available } };
    if (!change.granted) {
      const [withdrawn] = await tx
        .update(permissions)
        .set({ revokedAt: new Date() })
        .where(eq(permissions.authorId, authorId))
        .returning();
      return {
        status: 200,
        body: { ...snapshot(authorId, emailDigest, withdrawn), available },
        cancel: { authorId, consentId: withdrawn.consentId },
      };
    }
    if (!grantTime) return { status: 409 };
    const evidence = {
      consentId: randomUUID(),
      emailDigest,
      policyVersion,
      grantedAt: grantTime,
      revokedAt: null,
    };
    const [saved] = await tx
      .insert(permissions)
      .values({ authorId, ...evidence })
      .onConflictDoUpdate({ target: permissions.authorId, set: evidence })
      .returning();
    return { status: 200, body: { ...snapshot(authorId, emailDigest, saved), available } };
  });
  if (result.cancel) await cancelInvitation(result.cancel.authorId, result.cancel.consentId);
  return { status: result.status, body: result.body ?? null };
}
