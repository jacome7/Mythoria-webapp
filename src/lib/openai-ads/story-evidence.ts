import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { analyticsAttributions, type AnalyticsConsent } from '@/db/schema';
import { analyticsPrivacyPaused } from '@/lib/analytics/destinations';
import { adStart } from './capi';
import { OPPREF_MAX_AGE_MS } from './context';
import { sha256HexNode } from './hashing.server';
import type {
  AdContext,
  StoredStoryAdsEvidence,
  StoryAdsEvidence,
  StoryAdsSuppression,
} from './types';

const MAX_EVIDENCE_AGE_MS = 7 * 24 * 60 * 60_000 - 10 * 60_000;
const CLICK_REFERENCE = /^[A-Za-z0-9_.~-]{1,512}$/;

export const storyAdsReceipt = {
  consent: analyticsAttributions.consent,
  consentVersion: analyticsAttributions.consentVersion,
  consentChoiceAt: analyticsAttributions.consentChoiceAt,
  expiresAt: analyticsAttributions.expiresAt,
  revokedAt: analyticsAttributions.revokedAt,
  advertisingRevokedAt: analyticsAttributions.advertisingRevokedAt,
};

export type StoryAdsReceipt = {
  consent: AnalyticsConsent;
  consentVersion: number | null;
  consentChoiceAt: Date | string | null;
  expiresAt: Date | string;
  revokedAt: Date | string | null;
  advertisingRevokedAt: Date | string | null;
};

export function storyAdsSuppression(
  evidence: StoredStoryAdsEvidence | null,
  receipt: StoryAdsReceipt | null,
  now: Date,
): StoryAdsSuppression | undefined {
  if (!evidence) return 'story_ad_evidence_missing';
  if ('suppression' in evidence) return evidence.suppression;
  if (!(Date.parse(evidence.expiresAt) > now.getTime())) return 'story_ad_evidence_expired';
  if (!receipt) return 'story_ad_evidence_missing';
  if (
    receipt.revokedAt ||
    receipt.advertisingRevokedAt ||
    receipt.consentVersion !== evidence.consentVersion ||
    !receipt.consentChoiceAt ||
    new Date(receipt.consentChoiceAt).getTime() !== Date.parse(evidence.consentChoiceAt)
  )
    return 'story_ad_evidence_revoked';
  if (!(new Date(receipt.expiresAt) > now)) return 'story_ad_evidence_expired';
  if (receipt.consent.analyticsStorage !== 'granted' || receipt.consent.adUserData !== 'granted')
    return 'story_ad_evidence_denied';
}

export function withoutExpiredStoryClick(evidence: StoryAdsEvidence, now: Date): StoryAdsEvidence {
  const { opprefHash, opprefExpiresAt, ...grant } = evidence;
  return opprefHash && opprefExpiresAt && Date.parse(opprefExpiresAt) > now.getTime()
    ? evidence
    : grant;
}

export function originalStoryClickReference(
  evidence: StoryAdsEvidence,
  currentReference: string | null,
  now: Date,
): string | undefined {
  if (
    currentReference &&
    CLICK_REFERENCE.test(currentReference) &&
    sha256HexNode(currentReference) === withoutExpiredStoryClick(evidence, now).opprefHash
  )
    return currentReference;
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function captureStoryAdsEvidence(
  tx: Transaction,
  input: {
    attributionId?: string;
    authorId: string;
    clientId?: string;
    sessionId?: number;
    consent?: AnalyticsConsent;
    adContext?: AdContext | null;
    consentVersion?: number;
    consentGrantedAt?: Date;
  },
): Promise<StoryAdsEvidence | undefined> {
  const start = adStart();
  const {
    adContext,
    attributionId,
    authorId,
    clientId,
    sessionId,
    consentVersion,
    consentGrantedAt,
  } = input;
  if (
    !start ||
    analyticsPrivacyPaused() ||
    input.consent?.analyticsStorage !== 'granted' ||
    input.consent.adUserData !== 'granted' ||
    adContext?.adConsent !== 'granted' ||
    !attributionId ||
    !clientId ||
    !/^[0-9]+[.][0-9]+$/.test(clientId) ||
    !sessionId ||
    !Number.isSafeInteger(sessionId) ||
    sessionId < 1 ||
    !consentVersion ||
    !consentGrantedAt
  )
    return;

  const capturedAt = Date.parse(adContext.capturedAt);
  if (
    !Number.isFinite(capturedAt) ||
    capturedAt < start.getTime() ||
    capturedAt > Date.now() ||
    !(consentGrantedAt.getTime() <= capturedAt) ||
    sessionId * 1000 > capturedAt
  )
    return;

  try {
    // Keep an optional-measurement failure out of the story/payment transaction.
    return await tx.transaction(async (savepoint) => {
      const [receipt] = await savepoint
        .select({
          ...storyAdsReceipt,
          createdAt: analyticsAttributions.createdAt,
          oppref: analyticsAttributions.oppref,
          opprefCapturedAt: analyticsAttributions.opprefCapturedAt,
        })
        .from(analyticsAttributions)
        .where(
          and(
            eq(analyticsAttributions.attributionId, attributionId),
            eq(analyticsAttributions.authorId, authorId),
            eq(analyticsAttributions.clientId, clientId),
            eq(analyticsAttributions.sessionId, sessionId),
            sql`coalesce(${analyticsAttributions.latestAttributionAt}, ${analyticsAttributions.createdAt}) <= ${adContext.capturedAt}::timestamptz`,
          ),
        )
        .for('share');
      if (!receipt || receipt.createdAt.getTime() > capturedAt) return;
      const clickCapturedAt = receipt.opprefCapturedAt?.getTime() ?? Number.NaN;
      const clickExpiresAt = clickCapturedAt + OPPREF_MAX_AGE_MS;
      const click =
        adContext.oppref &&
        adContext.oppref === receipt.oppref &&
        CLICK_REFERENCE.test(adContext.oppref) &&
        clickCapturedAt <= capturedAt &&
        clickExpiresAt > capturedAt
          ? adContext.oppref
          : undefined;
      const evidence: StoryAdsEvidence = {
        receiptId: attributionId,
        capturedAt: adContext.capturedAt,
        expiresAt: new Date(
          Math.min(receipt.expiresAt.getTime(), capturedAt + MAX_EVIDENCE_AGE_MS),
        ).toISOString(),
        consentVersion,
        consentChoiceAt: consentGrantedAt.toISOString(),
        ...(click
          ? {
              opprefHash: sha256HexNode(click),
              opprefExpiresAt: new Date(clickExpiresAt).toISOString(),
            }
          : {}),
      };
      if (!storyAdsSuppression(evidence, receipt, new Date())) return evidence;
    });
  } catch {
    console.warn('[AdConversionOutbox]', { outcome: 'story_ad_evidence_capture_failed' });
  }
}
