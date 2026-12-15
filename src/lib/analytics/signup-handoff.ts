import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { analyticsAttributions, analyticsOutbox, analyticsSignupHandoffs } from '@/db/schema';
import { safeAcquisition } from './acquisition';
import { isGaClientId } from './destinations';
import { sanitizeVendorPublicPath } from './page-context';
import { canRecoverSignUp, signUpOutboxEntry } from './signup';

export const SIGNUP_HANDOFF_MAX_AGE_SECONDS = 30 * 60;
const SIGNUP_EVIDENCE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export async function purgeSignupHandoffs(now = new Date()): Promise<void> {
  const consumedBefore = new Date(now.getTime() - SIGNUP_EVIDENCE_RETENTION_MS);
  const expired = db
    .select({ id: analyticsSignupHandoffs.handoffId })
    .from(analyticsSignupHandoffs)
    .where(
      or(
        and(isNull(analyticsSignupHandoffs.consumedAt), lt(analyticsSignupHandoffs.expiresAt, now)),
        and(
          isNotNull(analyticsSignupHandoffs.consumedAt),
          lt(analyticsSignupHandoffs.consumedAt, consumedBefore),
        ),
      ),
    )
    .limit(250);
  await db
    .delete(analyticsSignupHandoffs)
    .where(inArray(analyticsSignupHandoffs.handoffId, expired));
}

export function signupHandoffCookie(reference: string): string {
  return `mythoria_signup_${reference}`;
}

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export async function beginSignupHandoff({
  attributionId,
  consentVersion,
  consentChoiceAt,
  occurredAt,
}: {
  attributionId: string;
  consentVersion: number;
  consentChoiceAt: Date;
  occurredAt: Date;
}) {
  const [receipt] = await db
    .select()
    .from(analyticsAttributions)
    .where(
      and(
        eq(analyticsAttributions.attributionId, attributionId),
        gt(analyticsAttributions.expiresAt, occurredAt),
        isNull(analyticsAttributions.revokedAt),
        isNull(analyticsAttributions.authorId),
      ),
    )
    .limit(1);
  if (
    !receipt ||
    !receipt.consent ||
    !isGaClientId(receipt.clientId) ||
    !receipt.sessionId ||
    receipt.sessionId * 1000 > occurredAt.getTime()
  )
    return undefined;
  if (
    receipt.consentChoiceAt?.getTime() !== consentChoiceAt.getTime() ||
    receipt.consentVersion !== consentVersion
  )
    return undefined;

  const secret = randomBytes(32).toString('base64url');
  const [handoff] = await db
    .insert(analyticsSignupHandoffs)
    .values({
      bindingHash: digest(secret),
      attributionId,
      consentVersion,
      consentChoiceAt,
      clientId: receipt.clientId,
      sessionId: receipt.sessionId,
      consent: receipt.advertisingRevokedAt
        ? { ...receipt.consent, adUserData: 'denied', adPersonalization: 'denied' }
        : receipt.consent,
      campaign: safeAcquisition({
        utm_source: receipt.utmSource ?? undefined,
        utm_medium: receipt.utmMedium ?? undefined,
        utm_campaign: receipt.utmCampaign ?? undefined,
      }),
      landingPath: sanitizeVendorPublicPath(receipt.firstLandingPath ?? ''),
      occurredAt,
      expiresAt: new Date(occurredAt.getTime() + SIGNUP_HANDOFF_MAX_AGE_SECONDS * 1000),
    })
    .returning({ reference: analyticsSignupHandoffs.handoffId });
  return handoff && { ...handoff, secret };
}

type SignupHandoffResult =
  | 'linked'
  | 'pending'
  | 'receipt_unavailable'
  | 'signup_handoff_missing'
  | 'signup_handoff_invalid';

export async function consumeSignupHandoff({
  reference,
  secret,
  authorId,
  clerkUserId,
  occurredAt,
  now,
}: {
  reference: string;
  secret: string;
  authorId: string;
  clerkUserId: string;
  occurredAt: Date | undefined;
  now: Date;
}): Promise<SignupHandoffResult> {
  if (!canRecoverSignUp(occurredAt, now)) return 'signup_handoff_invalid';
  return db.transaction(async (tx) => {
    const [handoff] = await tx
      .select()
      .from(analyticsSignupHandoffs)
      .where(
        and(
          eq(analyticsSignupHandoffs.handoffId, reference),
          eq(analyticsSignupHandoffs.bindingHash, digest(secret)),
          gt(analyticsSignupHandoffs.expiresAt, now),
        ),
      )
      .for('update');
    if (!handoff) return 'signup_handoff_missing';
    if (handoff.consumedAt)
      return handoff.authorId === authorId ? 'linked' : 'signup_handoff_invalid';
    if (
      handoff.occurredAt > occurredAt ||
      handoff.consentChoiceAt > occurredAt ||
      handoff.sessionId * 1000 > occurredAt.getTime()
    )
      return 'signup_handoff_invalid';

    const [receipt] = await tx
      .update(analyticsAttributions)
      .set({
        authorId,
        linkedAt: now,
      })
      .where(
        and(
          eq(analyticsAttributions.attributionId, handoff.attributionId),
          gt(analyticsAttributions.expiresAt, now),
          isNull(analyticsAttributions.revokedAt),
          or(isNull(analyticsAttributions.authorId), eq(analyticsAttributions.authorId, authorId)),
        ),
      )
      .returning({ id: analyticsAttributions.attributionId });
    if (!receipt) return 'receipt_unavailable';

    const signUp = signUpOutboxEntry(clerkUserId, occurredAt);
    const params = {
      ...handoff.campaign,
      ...(handoff.landingPath ? { landing_path: handoff.landingPath } : {}),
    };
    const evidence = {
      authorId,
      attributionId: handoff.attributionId,
      clientId: handoff.clientId,
      sessionId: handoff.sessionId,
      consent: handoff.consent,
      engagementTimeMsec: 1,
      availableAt: now,
    };
    const [updated] = await tx
      .insert(analyticsOutbox)
      .values({
        ...signUp,
        ...evidence,
        suppressionReason: null,
        params: { ...signUp.params, ...params },
      })
      .onConflictDoUpdate({
        target: analyticsOutbox.dedupeKey,
        set: {
          ...evidence,
          params: sql`${analyticsOutbox.params} || ${JSON.stringify(params)}::jsonb`,
          suppressionReason: null,
          lastError: null,
        },
        setWhere: and(
          eq(analyticsOutbox.authorId, authorId),
          eq(analyticsOutbox.occurredAt, occurredAt),
          isNull(analyticsOutbox.attributionId),
          isNull(analyticsOutbox.claimedAt),
          isNull(analyticsOutbox.claimToken),
          isNull(analyticsOutbox.deliveredAt),
          isNull(analyticsOutbox.skippedAt),
        ),
      })
      .returning({ id: analyticsOutbox.outboxId });
    if (!updated) return 'pending';
    await tx
      .update(analyticsSignupHandoffs)
      .set({ authorId, consumedAt: now })
      .where(eq(analyticsSignupHandoffs.handoffId, handoff.handoffId));
    return 'linked';
  });
}
