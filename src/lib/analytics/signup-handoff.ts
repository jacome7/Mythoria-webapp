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

export function authEntryCookie(reference: string): string {
  return `mythoria_auth_${reference}`;
}

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

type ConsentEvidence = { consentVersion: number; consentChoiceAt: Date };
type AuthBinding = ConsentEvidence & {
  reference: string;
  secret: string;
  attributionId: string;
  now: Date;
};
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function beginSignupHandoff({
  attributionId,
  consentVersion,
  consentChoiceAt,
  occurredAt,
  analyticsContext,
  prepareSignIn = false,
}: {
  attributionId: string;
  consentVersion: number;
  consentChoiceAt: Date;
  occurredAt: Date;
  analyticsContext?: { clientId: string; sessionId: number };
  prepareSignIn?: boolean;
}) {
  return db.transaction(async (tx) => {
    const [receipt] = await tx
      .select()
      .from(analyticsAttributions)
      .where(
        and(
          eq(analyticsAttributions.attributionId, attributionId),
          gt(analyticsAttributions.expiresAt, occurredAt),
          isNull(analyticsAttributions.revokedAt),
          prepareSignIn ? undefined : isNull(analyticsAttributions.authorId),
        ),
      )
      .for('share');
    if (
      !receipt ||
      !receipt.consent ||
      !isGaClientId(receipt.clientId) ||
      !receipt.sessionId ||
      receipt.sessionId * 1000 > occurredAt.getTime() ||
      // Restricted surfaces cannot call GA. Accept only the same browser's recent original session.
      (!analyticsContext &&
        occurredAt.getTime() - receipt.sessionId * 1000 >= SIGNUP_HANDOFF_MAX_AGE_SECONDS * 1000) ||
      (analyticsContext &&
        (receipt.clientId !== analyticsContext.clientId ||
          receipt.sessionId !== analyticsContext.sessionId))
    )
      return undefined;
    if (
      receipt.consentChoiceAt?.getTime() !== consentChoiceAt.getTime() ||
      receipt.consentVersion !== consentVersion
    )
      return undefined;

    const secret = randomBytes(32).toString('base64url');
    const [handoff] = await tx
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
  });
}

async function readAuthEntry(tx: Transaction, binding: AuthBinding) {
  const [handoff] = await tx
    .select()
    .from(analyticsSignupHandoffs)
    .where(
      and(
        eq(analyticsSignupHandoffs.handoffId, binding.reference),
        eq(analyticsSignupHandoffs.bindingHash, digest(binding.secret)),
        eq(analyticsSignupHandoffs.attributionId, binding.attributionId),
        eq(analyticsSignupHandoffs.consentVersion, binding.consentVersion),
        eq(analyticsSignupHandoffs.consentChoiceAt, binding.consentChoiceAt),
        isNull(analyticsSignupHandoffs.consumedAt),
        gt(analyticsSignupHandoffs.expiresAt, binding.now),
      ),
    )
    .for('update');
  return handoff;
}

function currentReceipt(binding: AuthBinding) {
  return [
    eq(analyticsAttributions.attributionId, binding.attributionId),
    eq(analyticsAttributions.consentVersion, binding.consentVersion),
    eq(analyticsAttributions.consentChoiceAt, binding.consentChoiceAt),
    isNull(analyticsAttributions.revokedAt),
    gt(analyticsAttributions.expiresAt, binding.now),
  ];
}

function authEventContext(handoff: typeof analyticsSignupHandoffs.$inferSelect) {
  return {
    attributionId: handoff.attributionId,
    clientId: handoff.clientId,
    sessionId: handoff.sessionId,
    consent: { ...handoff.consent, adUserData: 'denied', adPersonalization: 'denied' } as const,
    engagementTimeMsec: 1,
    params: {
      method: 'unknown',
      consent_version: handoff.consentVersion,
      consent_choice_at: handoff.consentChoiceAt.toISOString(),
    },
  };
}

export async function activateSignupHandoff(binding: AuthBinding): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Keep the receipt before the handoff in the lock order used by withdrawal.
    const [receipt] = await tx
      .select({ id: analyticsAttributions.attributionId })
      .from(analyticsAttributions)
      .where(and(...currentReceipt(binding), isNull(analyticsAttributions.authorId)))
      .for('share');
    if (!receipt) return false;
    const handoff = await readAuthEntry(tx, binding);
    if (!handoff) return false;
    await tx
      .insert(analyticsOutbox)
      .values({
        ...authEventContext(handoff),
        eventName: 'sign_up_started',
        dedupeKey: `sign_up_started:${handoff.handoffId}`,
        occurredAt: binding.now,
      })
      .onConflictDoNothing({ target: analyticsOutbox.dedupeKey });
    return true;
  });
}

export async function recordReturningLogin(
  binding: AuthBinding & {
    sessionId: string;
    sessionCreatedAt: Date;
    accountCreatedAt: Date;
    authorId: string;
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [receipt] = await tx
      .select({ id: analyticsAttributions.attributionId })
      .from(analyticsAttributions)
      .where(
        and(
          ...currentReceipt(binding),
          or(
            isNull(analyticsAttributions.authorId),
            eq(analyticsAttributions.authorId, binding.authorId),
          ),
        ),
      )
      .for('update');
    if (!receipt) return false;
    const handoff = await readAuthEntry(tx, binding);
    if (
      !handoff ||
      binding.accountCreatedAt >= handoff.occurredAt ||
      binding.sessionCreatedAt < handoff.occurredAt ||
      binding.sessionCreatedAt > binding.now
    )
      return false;

    await tx
      .update(analyticsAttributions)
      .set({ authorId: binding.authorId, linkedAt: binding.now })
      .where(eq(analyticsAttributions.attributionId, receipt.id));

    await tx
      .insert(analyticsOutbox)
      .values({
        ...authEventContext(handoff),
        authorId: binding.authorId,
        eventName: 'login',
        dedupeKey: `login:sha256:${digest(`login:${binding.sessionId}`)}`,
        occurredAt: binding.sessionCreatedAt,
      })
      .onConflictDoNothing({ target: analyticsOutbox.dedupeKey });
    await tx
      .delete(analyticsSignupHandoffs)
      .where(eq(analyticsSignupHandoffs.handoffId, handoff.handoffId));
    return true;
  });
}

type SignupHandoffResult =
  | 'linked'
  | 'pending'
  | 'receipt_unavailable'
  | 'signup_handoff_missing'
  | 'signup_handoff_invalid';

export async function consumeSignupHandoff(
  binding: AuthBinding & {
    authorId: string;
    clerkUserId: string;
    occurredAt: Date | undefined;
  },
): Promise<SignupHandoffResult> {
  const { authorId, clerkUserId, occurredAt, now } = binding;
  if (!canRecoverSignUp(occurredAt, now)) return 'signup_handoff_invalid';
  return db.transaction(async (tx) => {
    const [receipt] = await tx
      .select({ id: analyticsAttributions.attributionId })
      .from(analyticsAttributions)
      .where(
        and(
          ...currentReceipt(binding),
          or(isNull(analyticsAttributions.authorId), eq(analyticsAttributions.authorId, authorId)),
        ),
      )
      .for('update');
    if (!receipt) return 'receipt_unavailable';
    const [handoff] = await tx
      .select()
      .from(analyticsSignupHandoffs)
      .where(
        and(
          eq(analyticsSignupHandoffs.handoffId, binding.reference),
          eq(analyticsSignupHandoffs.bindingHash, digest(binding.secret)),
          eq(analyticsSignupHandoffs.attributionId, binding.attributionId),
          gt(analyticsSignupHandoffs.expiresAt, now),
        ),
      )
      .for('update');
    if (!handoff) return 'signup_handoff_missing';
    if (
      handoff.consentVersion !== binding.consentVersion ||
      handoff.consentChoiceAt.getTime() !== binding.consentChoiceAt.getTime()
    )
      return 'signup_handoff_invalid';
    if (handoff.consumedAt)
      return handoff.authorId === authorId ? 'linked' : 'signup_handoff_invalid';
    if (
      handoff.occurredAt > occurredAt ||
      handoff.consentChoiceAt > occurredAt ||
      handoff.sessionId * 1000 > occurredAt.getTime()
    )
      return 'signup_handoff_invalid';

    await tx
      .update(analyticsAttributions)
      .set({
        authorId,
        linkedAt: now,
      })
      .where(eq(analyticsAttributions.attributionId, receipt.id));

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
