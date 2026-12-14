import { createHash, randomUUID } from 'crypto';
import { PremiumBookContractError } from '@/lib/premium-children-book/contract';
import { and, desc, eq, inArray, like, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  analyticsOutbox,
  authorCreditBalances,
  creditLedger,
  productGenerationRequests,
  surveyRewardEntitlements,
  type AnalyticsConsent,
  type ProductGenerationAction,
  type ProductGenerationRequest,
  type NewAnalyticsOutboxEntry,
} from '@/db/schema';
import type { ClientAnalyticsContext } from '@/lib/analytics/ecommerce';
import {
  consumeDirectOrder,
  DirectPaymentError,
  isDirectPaymentsEnabled,
  restoreDirectOrderByAction,
} from '@/lib/direct-payments';
import { analyticsReference } from '@/lib/analytics/reference';
import { conversions, type OpenAiConversion } from '@/lib/openai-ads/events';
import { enqueueAdConversion } from '@/lib/openai-ads/outbox';
import { sanitizeAdContext, type AdContext } from '@/lib/openai-ads/types';
import {
  encodePremiumSelfPrintPin,
  type PremiumSelfPrintPin,
} from '@/lib/premium-children-book/self-print';

type ProductCreditEvent = 'audioBookGeneration' | 'selfPrinting';

/** Funding other than the author's credit balance. Absent means "paid with credits". */
export type ProductGenerationFunding = { type: 'survey_reward'; entitlementId: string };

export type SurveyRewardFundingErrorCode =
  | 'entitlement_not_found'
  | 'entitlement_forbidden'
  | 'entitlement_status'
  | 'entitlement_expired'
  | 'entitlement_mismatch'
  | 'product_in_progress';

export class SurveyRewardFundingError extends Error {
  constructor(
    readonly code: SurveyRewardFundingErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'SurveyRewardFundingError';
  }
}

/** Reward type granted by an entitlement for each product action. */
const REWARD_TYPE_FOR_ACTION: Record<ProductGenerationAction, 'pdf' | 'audiobook'> = {
  self_print: 'pdf',
  audiobook_generation: 'audiobook',
};

const ACTIVE_REQUEST_STATUSES = ['pending', 'queued', 'running'] as const;
const REWARD_REQUEST_KEY_PREFIX = 'survey_reward:';

export interface StartProductGenerationInput {
  actionType: ProductGenerationAction;
  authorId: string;
  userId?: string;
  storyId: string;
  idempotencyKey: string;
  directOrderId?: string;
  directOptions?: Record<string, unknown>;
  creditsSpent: number;
  creditEventType: ProductCreditEvent;
  premiumSelfPrint?: PremiumSelfPrintPin;
  attributionId?: string;
  analyticsContext?: ClientAnalyticsContext;
  analyticsConsent?: AnalyticsConsent;
  primaryIntent?: string;
  landingSlug?: string;
  /**
   * When set, the start is funded by a survey reward instead of credits: no balance check and no
   * ledger/balance writes. `creditsSpent` must be 0 and the idempotency key is derived from the
   * entitlement attempt (`survey_reward:{entitlementId}:{attempt}`).
   */
  funding?: ProductGenerationFunding;
  /**
   * OpenAI Ads request context, stored on the request and read when the run is confirmed queued.
   * Omitted by callers without a browser/consent context (MCP), which then enqueue no conversion.
   * Ignored for survey-reward funding, which is never reported as a conversion.
   */
  adContext?: AdContext | null;
}

export interface StartProductGenerationResult {
  request: ProductGenerationRequest;
  remainingCredits: number;
  duplicate: boolean;
}

export class InsufficientProductCreditsError extends Error {
  constructor(readonly available: number) {
    super('Insufficient credits');
    this.name = 'InsufficientProductCreditsError';
  }
}

export interface PrintOrderRequestedAnalyticsInput {
  printRequestId: string;
  storyId: string;
  authorId: string;
  userId?: string;
  creditsSpent: number;
  numberOfCopies: number;
  occurredAt: Date;
  attributionId?: string;
  analyticsContext?: ClientAnalyticsContext;
  analyticsConsent?: AnalyticsConsent;
  primaryIntent?: string;
  landingSlug?: string;
}

export function printOrderRequestedOutboxEntry(
  input: PrintOrderRequestedAnalyticsInput,
): NewAnalyticsOutboxEntry | undefined {
  const consent = input.analyticsContext?.consent || input.analyticsConsent;
  if (consent?.analyticsStorage !== 'granted') return undefined;
  return {
    dedupeKey: `print_order_requested:${input.printRequestId}`,
    eventName: 'print_order_requested',
    authorId: input.authorId,
    attributionId: input.attributionId,
    clientId: input.analyticsContext?.clientId,
    userId: input.userId,
    sessionId: input.analyticsContext?.sessionId,
    consent,
    pageLocation: input.analyticsContext?.pageLocation,
    pageReferrer: input.analyticsContext?.pageReferrer,
    engagementTimeMsec: input.analyticsContext?.engagementTimeMsec,
    params: {
      item_id: analyticsReference(input.storyId),
      action_type: 'print_order',
      print_request_ref: analyticsReference(input.printRequestId),
      credits_spent: input.creditsSpent,
      number_of_copies: input.numberOfCopies,
      ...(input.primaryIntent ? { primary_intent: input.primaryIntent } : {}),
      ...(input.landingSlug ? { landing_slug: input.landingSlug } : {}),
    },
    occurredAt: input.occurredAt,
  };
}

const requestedEventName = (actionType: ProductGenerationAction) =>
  actionType === 'self_print' ? 'self_print_requested' : 'audiobook_generation_requested';

const failedEventName = (actionType: ProductGenerationAction) =>
  actionType === 'self_print' ? 'self_print_failed' : 'audiobook_generation_failed';

const directProduct = (actionType: ProductGenerationAction) =>
  actionType === 'self_print' ? 'self_print' : 'audiobook';

function directRequestPrefix(input: StartProductGenerationInput) {
  const revision = input.idempotencyKey.match(/^premium-audiobook:[a-f\d-]{36}:/i)?.[0] ?? '';
  return `${revision}direct:${input.directOrderId?.toLowerCase()}:`;
}

const referenceParams = (request: ProductGenerationRequest) =>
  request.actionType === 'self_print'
    ? { workflow_ref: analyticsReference(request.runId) }
    : { run_ref: analyticsReference(request.runId) };

const eventParams = (request: ProductGenerationRequest): Record<string, unknown> => ({
  item_id: analyticsReference(request.storyId),
  action_type: request.actionType,
  credits_spent: request.creditsSpent,
  ...(request.fundingSource === 'survey_reward' ? { funding_source: 'survey_reward' } : {}),
  ...referenceParams(request),
  ...(request.primaryIntent ? { primary_intent: request.primaryIntent } : {}),
  ...(request.landingSlug ? { landing_slug: request.landingSlug } : {}),
});

export async function startProductGeneration(
  input: StartProductGenerationInput,
): Promise<StartProductGenerationResult> {
  const direct = !input.funding && (isDirectPaymentsEnabled() || Boolean(input.directOrderId));
  if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 255) {
    throw new Error('Invalid idempotency key');
  }
  if (!input.funding && input.idempotencyKey.startsWith(REWARD_REQUEST_KEY_PREFIX)) {
    throw new Error('Reserved product generation idempotency key');
  }
  if (input.premiumSelfPrint && input.actionType !== 'self_print') {
    throw new Error('Invalid premium self-print product');
  }
  if (direct && !input.directOrderId) throw new DirectPaymentError('payment_required', 402);
  if (input.funding) {
    if (input.creditsSpent !== 0) throw new Error('Reward-funded requests cannot spend credits');
  } else if (!direct && (!Number.isInteger(input.creditsSpent) || input.creditsSpent <= 0)) {
    throw new Error('Invalid product generation credit cost');
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.authorId}))`);

    if (input.funding) return startRewardFundedGeneration(tx, input, input.funding);

    const directPrefix = input.directOrderId ? directRequestPrefix(input) : null;
    const directFingerprint = directPrefix
      ? createHash('sha256')
          .update(JSON.stringify(input.directOptions ?? {}))
          .digest('hex')
      : null;
    const [existingByKey] = directPrefix
      ? await tx
          .select()
          .from(productGenerationRequests)
          .where(like(productGenerationRequests.idempotencyKey, `${directPrefix}%`))
          .orderBy(desc(productGenerationRequests.createdAt))
          .limit(1)
      : await tx
          .select()
          .from(productGenerationRequests)
          .where(eq(productGenerationRequests.idempotencyKey, input.idempotencyKey));
    if (existingByKey) {
      if (
        existingByKey.authorId !== input.authorId ||
        existingByKey.storyId !== input.storyId ||
        existingByKey.actionType !== input.actionType
      ) {
        throw new Error('Idempotency key is already in use');
      }
      if (!directPrefix || existingByKey.status !== 'failed') {
        assertProductFundingMatch(existingByKey, directPrefix, directFingerprint);
        if (input.directOrderId && existingByKey.status === 'pending') {
          await consumeDirectOrder(
            {
              authorId: input.authorId,
              orderId: input.directOrderId,
              product: directProduct(input.actionType),
              targetId: input.storyId,
              actionId: existingByKey.runId,
            },
            tx,
          );
        }
        return {
          request: existingByKey,
          remainingCredits: await readCreditBalance(tx, input.authorId),
          duplicate: true,
        };
      }
    }

    const [activeRequest] = await tx
      .select()
      .from(productGenerationRequests)
      .where(
        and(
          eq(productGenerationRequests.authorId, input.authorId),
          eq(productGenerationRequests.storyId, input.storyId),
          eq(productGenerationRequests.actionType, input.actionType),
          inArray(productGenerationRequests.status, ['pending', 'queued', 'running']),
        ),
      );
    if (activeRequest) {
      assertProductFundingMatch(activeRequest, directPrefix, directFingerprint);
      if (directPrefix) {
        // Existing launches for this exact order were resolved above. A route may not
        // launch an unrelated pending request when the current paid order is ready.
        throw new DirectPaymentError('product_generation_in_progress', 409);
      }
      const [balance] = await tx
        .select({ totalCredits: authorCreditBalances.totalCredits })
        .from(authorCreditBalances)
        .where(eq(authorCreditBalances.authorId, input.authorId));
      return {
        request: activeRequest,
        remainingCredits: balance?.totalCredits ?? 0,
        duplicate: true,
      };
    }

    const [balance] = await tx
      .select({ totalCredits: authorCreditBalances.totalCredits })
      .from(authorCreditBalances)
      .where(eq(authorCreditBalances.authorId, input.authorId));
    if (input.premiumSelfPrint?.premiumBook.readingProof) {
      throw new PremiumBookContractError(
        'Reading proof editions are unavailable for paid printing',
      );
    }
    const currentBalance = balance?.totalCredits ?? 0;
    const creditsSpent = direct ? 0 : input.creditsSpent;
    const runId = randomUUID();
    if (direct) {
      if (!input.directOrderId) throw new DirectPaymentError('payment_required', 402);
      await consumeDirectOrder(
        {
          authorId: input.authorId,
          orderId: input.directOrderId,
          product: directProduct(input.actionType),
          targetId: input.storyId,
          actionId: runId,
        },
        tx,
      );
    } else {
      if (currentBalance < creditsSpent) throw new InsufficientProductCreditsError(currentBalance);
      await tx.insert(creditLedger).values({
        authorId: input.authorId,
        amount: -creditsSpent,
        creditEventType: input.creditEventType,
        storyId: input.storyId,
        idempotencyKey: `product_generation:${runId}`,
      });
      await tx
        .update(authorCreditBalances)
        .set({
          totalCredits: sql`${authorCreditBalances.totalCredits} - ${creditsSpent}`,
          lastUpdated: new Date(),
        })
        .where(eq(authorCreditBalances.authorId, input.authorId));
    }

    const analyticsConsent = input.analyticsContext?.consent || input.analyticsConsent;
    const [created] = await tx
      .insert(productGenerationRequests)
      .values({
        runId,
        actionType: input.actionType,
        storyId: input.storyId,
        authorId: input.authorId,
        userId: input.userId,
        idempotencyKey: directPrefix
          ? `${directPrefix}${runId}:${directFingerprint}`
          : input.idempotencyKey,
        creditsSpent,
        ...(direct && { fundingSource: 'direct_payment' as const }),
        ...(input.premiumSelfPrint && {
          queueReference: encodePremiumSelfPrintPin(input.storyId, input.premiumSelfPrint),
        }),
        attributionId: input.attributionId,
        clientId: input.analyticsContext?.clientId,
        sessionId: input.analyticsContext?.sessionId,
        consent: analyticsConsent,
        primaryIntent: input.primaryIntent,
        landingSlug: input.landingSlug,
        pageLocation: input.analyticsContext?.pageLocation,
        pageReferrer: input.analyticsContext?.pageReferrer,
        engagementTimeMsec: input.analyticsContext?.engagementTimeMsec,
        adContext: sanitizeAdContext(input.adContext) ?? null,
      })
      .returning();
    if (!created) throw new Error('Failed to create product generation request');

    return {
      request: created,
      remainingCredits: currentBalance - creditsSpent,
      duplicate: false,
    };
  });
}

function assertProductFundingMatch(
  existing: ProductGenerationRequest,
  orderPrefix: string | null,
  fingerprint: string | null,
) {
  if (orderPrefix || existing.fundingSource === 'direct_payment') {
    if (
      !orderPrefix ||
      existing.fundingSource !== 'direct_payment' ||
      !existing.idempotencyKey.startsWith(orderPrefix)
    ) {
      throw new DirectPaymentError('product_generation_in_progress', 409);
    }
    if (!existing.idempotencyKey.endsWith(`:${fingerprint}`)) {
      throw new DirectPaymentError('product_launch_options_changed', 409);
    }
  }
}

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function readCreditBalance(tx: DbTransaction, authorId: string): Promise<number> {
  const [balance] = await tx
    .select({ totalCredits: authorCreditBalances.totalCredits })
    .from(authorCreditBalances)
    .where(eq(authorCreditBalances.authorId, authorId));
  return balance?.totalCredits ?? 0;
}

/**
 * Survey-reward start. Runs inside the author advisory-lock transaction of
 * `startProductGeneration`; the entitlement row is locked `FOR UPDATE` so a double click or a
 * concurrent retry cannot redeem the same gift twice.
 */
async function startRewardFundedGeneration(
  tx: DbTransaction,
  input: StartProductGenerationInput,
  funding: ProductGenerationFunding,
): Promise<StartProductGenerationResult> {
  const [entitlement] = await tx
    .select()
    .from(surveyRewardEntitlements)
    .where(eq(surveyRewardEntitlements.entitlementId, funding.entitlementId))
    .for('update');
  if (!entitlement) throw new SurveyRewardFundingError('entitlement_not_found');
  if (entitlement.authorId !== input.authorId) {
    throw new SurveyRewardFundingError('entitlement_forbidden');
  }
  if (
    entitlement.rewardType !== REWARD_TYPE_FOR_ACTION[input.actionType] ||
    entitlement.storyId !== input.storyId
  ) {
    throw new SurveyRewardFundingError('entitlement_mismatch');
  }

  // A retried HTTP call while the gift is already being produced returns the live run.
  if (entitlement.status === 'processing' && entitlement.productRunId) {
    const [linked] = await tx
      .select()
      .from(productGenerationRequests)
      .where(eq(productGenerationRequests.runId, entitlement.productRunId));
    if (
      linked &&
      linked.authorId === input.authorId &&
      linked.storyId === input.storyId &&
      linked.actionType === input.actionType &&
      linked.fundingSource === 'survey_reward' &&
      linked.rewardEntitlementId === entitlement.entitlementId &&
      (ACTIVE_REQUEST_STATUSES as readonly string[]).includes(linked.status)
    ) {
      return {
        request: linked,
        remainingCredits: await readCreditBalance(tx, input.authorId),
        duplicate: true,
      };
    }
  }

  if (entitlement.status !== 'selected' && entitlement.status !== 'failed') {
    throw new SurveyRewardFundingError('entitlement_status');
  }
  if (entitlement.expiresAt && entitlement.expiresAt.getTime() <= Date.now()) {
    throw new SurveyRewardFundingError('entitlement_expired');
  }

  const attempt = entitlement.attempts + 1;
  const rewardKey = `${REWARD_REQUEST_KEY_PREFIX}${entitlement.entitlementId}:${attempt}`;
  const [existingByKey] = await tx
    .select()
    .from(productGenerationRequests)
    .where(eq(productGenerationRequests.idempotencyKey, rewardKey));
  if (existingByKey) {
    if (
      existingByKey.authorId !== input.authorId ||
      existingByKey.storyId !== input.storyId ||
      existingByKey.actionType !== input.actionType ||
      existingByKey.fundingSource !== 'survey_reward' ||
      existingByKey.rewardEntitlementId !== entitlement.entitlementId
    ) {
      throw new SurveyRewardFundingError('entitlement_mismatch');
    }
    return {
      request: existingByKey,
      remainingCredits: await readCreditBalance(tx, input.authorId),
      duplicate: true,
    };
  }

  // Never run two productions of the same kind for one story, whoever funded the first one.
  const [activeRequest] = await tx
    .select()
    .from(productGenerationRequests)
    .where(
      and(
        eq(productGenerationRequests.authorId, input.authorId),
        eq(productGenerationRequests.storyId, input.storyId),
        eq(productGenerationRequests.actionType, input.actionType),
        inArray(productGenerationRequests.status, [...ACTIVE_REQUEST_STATUSES]),
      ),
    );
  if (activeRequest) throw new SurveyRewardFundingError('product_in_progress');
  if (input.premiumSelfPrint?.premiumBook.readingProof) {
    throw new PremiumBookContractError('Reading proof editions are unavailable for print rewards');
  }

  const runId = randomUUID();
  const now = new Date();
  const analyticsConsent = input.analyticsContext?.consent || input.analyticsConsent;
  const [created] = await tx
    .insert(productGenerationRequests)
    .values({
      runId,
      actionType: input.actionType,
      storyId: input.storyId,
      authorId: input.authorId,
      userId: input.userId,
      idempotencyKey: rewardKey,
      creditsSpent: 0,
      ...(input.premiumSelfPrint && {
        queueReference: encodePremiumSelfPrintPin(input.storyId, input.premiumSelfPrint),
      }),
      fundingSource: 'survey_reward',
      rewardEntitlementId: entitlement.entitlementId,
      attributionId: input.attributionId,
      clientId: input.analyticsContext?.clientId,
      sessionId: input.analyticsContext?.sessionId,
      consent: analyticsConsent,
      primaryIntent: input.primaryIntent,
      landingSlug: input.landingSlug,
      pageLocation: input.analyticsContext?.pageLocation,
      pageReferrer: input.analyticsContext?.pageReferrer,
      engagementTimeMsec: input.analyticsContext?.engagementTimeMsec,
    })
    .returning();
  if (!created) throw new Error('Failed to create product generation request');

  await tx
    .update(surveyRewardEntitlements)
    .set({
      status: 'processing',
      productRunId: runId,
      redeemedAt: now,
      attempts: attempt,
      failedAt: null,
      lastError: null,
      updatedAt: now,
    })
    .where(eq(surveyRewardEntitlements.entitlementId, entitlement.entitlementId));

  return {
    request: created,
    remainingCredits: await readCreditBalance(tx, input.authorId),
    duplicate: false,
  };
}

export async function markProductGenerationQueued(
  runId: string,
  queueReference?: string,
): Promise<ProductGenerationRequest> {
  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(productGenerationRequests)
      .where(eq(productGenerationRequests.runId, runId));
    if (!request) throw new Error('Product generation request not found');
    const printStartedBeforeReply =
      request.status === 'running' &&
      request.actionType === 'self_print' &&
      queueReference &&
      request.queueReference === queueReference &&
      request.adContext;
    if (request.status !== 'pending' && !printStartedBeforeReply) return request;

    const queuedAt = new Date();
    const [queued] = await tx
      .update(productGenerationRequests)
      // The captured ad context (raw IP / user agent) moves to the conversion outbox below and
      // is cleared here so it is not retained on the request.
      .set({
        status: printStartedBeforeReply ? 'running' : 'queued',
        queueReference,
        queuedAt: request.queuedAt ?? queuedAt,
        updatedAt: queuedAt,
        adContext: null,
      })
      .where(
        and(
          eq(productGenerationRequests.runId, runId),
          eq(productGenerationRequests.status, request.status),
        ),
      )
      .returning();
    const effective = queued || request;

    if (effective.consent?.analyticsStorage === 'granted') {
      await tx
        .insert(analyticsOutbox)
        .values({
          dedupeKey: `${requestedEventName(effective.actionType)}:${effective.runId}`,
          eventName: requestedEventName(effective.actionType),
          authorId: effective.authorId,
          attributionId: effective.attributionId,
          clientId: effective.clientId,
          userId: effective.userId,
          sessionId: effective.sessionId,
          consent: effective.consent,
          pageLocation: effective.pageLocation,
          pageReferrer: effective.pageReferrer,
          engagementTimeMsec: effective.engagementTimeMsec,
          params: eventParams(effective),
          occurredAt: queuedAt,
        })
        .onConflictDoNothing({ target: analyticsOutbox.dedupeKey });
    }

    // OpenAI Ads: funded customer requests only (survey rewards are excluded); requests without a
    // captured ad context (MCP, rows created before the column existed) are not reported.
    const adContext = sanitizeAdContext(request.adContext);
    if (effective.fundingSource !== 'survey_reward' && adContext) {
      await enqueueAdConversion(tx, {
        conversion: productAdConversion(effective.actionType, effective.runId),
        authorId: effective.authorId,
        adContext,
        occurredAt: queuedAt,
      });
    }

    return effective;
  });
}

/** OpenAI Ads conversion for a product run; its `eventId` is what the start routes return. */
export function productAdConversion(
  actionType: ProductGenerationAction,
  runId: string,
): OpenAiConversion {
  return actionType === 'self_print'
    ? conversions.selfPrintRequested(runId)
    : conversions.audiobookRequested(runId);
}

/**
 * Fails a still-`pending` request and refunds / releases its funding. The row is locked
 * `FOR UPDATE` and re-checked, so a request that a concurrent launcher already queued is left
 * untouched. Resolves `true` only when this call performed the compensation, so callers can gate
 * their own side effects (for example reverting `stories.audiobook_status`) on it.
 */
export async function compensateProductGeneration(
  runId: string,
  failureStage: string,
  failureCode: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(productGenerationRequests)
      .where(eq(productGenerationRequests.runId, runId))
      .for('update');
    if (!request || request.compensatedAt || request.status !== 'pending') return false;

    const terminalAt = new Date();
    if (request.fundingSource === 'survey_reward') {
      // Gift-funded start: nothing was debited, so nothing is refunded. The entitlement goes back
      // to a retryable state instead.
      if (request.rewardEntitlementId) {
        await tx
          .update(surveyRewardEntitlements)
          .set({
            status: 'failed',
            failedAt: terminalAt,
            lastError: `${failureStage}:${failureCode}`.slice(0, 255),
            updatedAt: terminalAt,
          })
          .where(
            and(
              eq(surveyRewardEntitlements.entitlementId, request.rewardEntitlementId),
              eq(surveyRewardEntitlements.productRunId, request.runId),
              eq(surveyRewardEntitlements.status, 'processing'),
            ),
          );
      }
    } else if (request.fundingSource === 'direct_payment') {
      await restoreDirectOrderByAction(
        { authorId: request.authorId, actionId: runId, product: directProduct(request.actionType) },
        tx,
      );
    } else {
      const [refund] = await tx
        .insert(creditLedger)
        .values({
          authorId: request.authorId,
          amount: request.creditsSpent,
          creditEventType: 'refund',
          storyId: request.storyId,
          idempotencyKey: `product_generation_refund:${request.runId}`,
        })
        .onConflictDoNothing({ target: creditLedger.idempotencyKey })
        .returning();
      if (refund) {
        await tx
          .update(authorCreditBalances)
          .set({
            totalCredits: sql`${authorCreditBalances.totalCredits} + ${request.creditsSpent}`,
            lastUpdated: terminalAt,
          })
          .where(eq(authorCreditBalances.authorId, request.authorId));
      }
    }

    await tx
      .update(productGenerationRequests)
      .set({
        status: 'failed',
        terminalAt,
        compensatedAt: terminalAt,
        failureStage,
        failureCode,
        updatedAt: terminalAt,
        // A failed request is never reported: do not retain its raw IP / user agent.
        adContext: null,
      })
      .where(eq(productGenerationRequests.runId, request.runId));

    if (request.consent?.analyticsStorage === 'granted') {
      await tx
        .insert(analyticsOutbox)
        .values({
          dedupeKey: `${failedEventName(request.actionType)}:${request.runId}`,
          eventName: failedEventName(request.actionType),
          authorId: request.authorId,
          attributionId: request.attributionId,
          clientId: request.clientId,
          userId: request.userId,
          sessionId: request.sessionId,
          consent: request.consent,
          pageLocation: request.pageLocation,
          pageReferrer: request.pageReferrer,
          engagementTimeMsec: request.engagementTimeMsec,
          params: {
            ...eventParams(request),
            duration_seconds: 0,
            failure_stage: failureStage,
            failure_code: failureCode,
          },
          occurredAt: terminalAt,
        })
        .onConflictDoNothing({ target: analyticsOutbox.dedupeKey });
    }
    return true;
  });
}
