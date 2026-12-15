import { z } from 'zod';
import { storyService } from '@/db/services';
import { publishAudiobookRequest } from '@/lib/pubsub';
import { sgwFetch } from '@/lib/sgw-client';
import { analyticsReference } from '@/lib/analytics/reference';
import { compensateProductGeneration, markProductGenerationQueued } from '@/lib/product-generation';
import type { PremiumBookMarker } from '@/lib/premium-children-book/contract';

/**
 * Shared "hand the pending request to the workflow" helpers. Both the direct-payment story routes
 * and the survey-reward redeem route call these, so the Pub/Sub / SGW contract lives in one place.
 * Callers create the durable request first (`startProductGeneration`); these helpers enqueue it,
 * compensate the request when enqueueing fails and mark it queued when it succeeds.
 */

interface LaunchRecovery {
  retry?: boolean;
}

const workflowRunSchema = z.object({
  run: z.object({
    runId: z.string(),
    storyId: z.string(),
    status: z.string(),
    gcpWorkflowExecution: z.string().nullish(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
  }),
});

async function lookupWorkflowRun(storyId: string, runId: string) {
  try {
    const response = await sgwFetch(`/internal/runs/${encodeURIComponent(runId)}`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return;
    const run = workflowRunSchema.parse(await response.json()).run;
    if (run.runId === runId && run.storyId === storyId) return run;
  } catch {
    // The reconciliation read can fail independently of the original dispatch.
  }
}

const workflowHasStarted = (status: string) => ['running', 'completed'].includes(status);
const workflowHasFailed = (status: string) => ['failed', 'blocked', 'cancelled'].includes(status);

export type LaunchAudiobookResult =
  { ok: true; messageId: string } | { ok: false; retryable?: true };

export async function launchAudiobookWorkflow(
  params: LaunchRecovery & {
    storyId: string;
    runId: string;
    voice: string;
    includeBackgroundMusic: boolean;
    premiumRevision?: string;
  },
): Promise<LaunchAudiobookResult> {
  const { storyId, runId, voice, includeBackgroundMusic, premiumRevision } = params;

  const reconcile = async (): Promise<LaunchAudiobookResult | undefined> => {
    const run = await lookupWorkflowRun(storyId, runId);
    if (!run) return;
    if (workflowHasStarted(run.status)) {
      const messageId = run.gcpWorkflowExecution || runId;
      await markProductGenerationQueued(runId, messageId);
      return { ok: true, messageId };
    }
    if (workflowHasFailed(run.status)) {
      await compensateProductGeneration(runId, 'generation', 'workflow_terminal_failed');
      return { ok: false };
    }
  };
  if (params.retry) {
    const recovered = await reconcile();
    if (recovered) return recovered;
  }

  // The premium workflow sets story status only after it verifies the queued revision.
  if (!premiumRevision && !params.retry) {
    await storyService.updateStory(storyId, { audiobookStatus: 'generating' });
  }

  // Publish the Pub/Sub message to trigger the audiobook generation workflow
  let messageId: string;
  try {
    messageId = String(
      await publishAudiobookRequest({
        storyId,
        runId,
        voice,
        includeBackgroundMusic,
        ...(premiumRevision && { premiumRevision }),
        timestamp: new Date().toISOString(),
      }),
    );
  } catch (pubsubError) {
    console.error('Failed to publish audiobook request:', pubsubError);

    return (await reconcile()) ?? { ok: false, retryable: true };
  }

  await markProductGenerationQueued(runId, messageId);
  console.info('[Audiobook] Generation request queued', {
    runRef: analyticsReference(runId),
  });
  return { ok: true, messageId };
}

export interface SelfPrintWorkflowSuccessResponse {
  success: true;
  storyId: string;
  workflowId: string;
  executionId: string;
  recipients: string[];
  message?: string;
}

interface SelfPrintWorkflowErrorResponse {
  success: false;
  error?: string;
  message?: string;
}

type SelfPrintWorkflowResponse = SelfPrintWorkflowSuccessResponse | SelfPrintWorkflowErrorResponse;

export type LaunchSelfPrintResult =
  { ok: true; result: SelfPrintWorkflowSuccessResponse } | { ok: false; retryable?: true };

const workflowRecipientsSchema = z.object({
  delivery: z.object({ recipients: z.array(z.object({ email: z.string() })) }),
});

export async function launchSelfPrintWorkflow(
  params: LaunchRecovery & {
    storyId: string;
    workflowId: string;
    locale: string;
    /** Extra recipients beyond the author; empty means "author only". */
    recipients: { email: string }[];
    generateCMYK: boolean;
    premiumBook?: Extract<PremiumBookMarker, { state: 'published' }>;
    requestedByAuthorId: string;
    requestedByEmail: string;
    includeStoryAuthorEmail?: boolean;
  },
): Promise<LaunchSelfPrintResult> {
  const { storyId, workflowId } = params;
  const reconcile = async (): Promise<LaunchSelfPrintResult | undefined> => {
    const run = await lookupWorkflowRun(storyId, workflowId);
    if (!run) return;
    if (workflowHasFailed(run.status)) {
      // Old SGW versions persisted a failed queue write on ambiguous transport errors. A
      // recorded execution or a terminal run from the reservation-aware worker is authoritative.
      if (run.gcpWorkflowExecution || run.metadata?.selfPrintDispatch || params.premiumBook) {
        await compensateProductGeneration(workflowId, 'generation', 'workflow_terminal_failed');
        return { ok: false };
      }
      return { ok: false, retryable: true };
    }
    if (run.gcpWorkflowExecution && (run.status === 'queued' || workflowHasStarted(run.status))) {
      const dispatch = workflowRecipientsSchema.safeParse(
        run.metadata?.selfPrintDispatch ?? run.metadata?.premiumSelfPrintDispatch ?? run.metadata,
      );
      await markProductGenerationQueued(workflowId, run.gcpWorkflowExecution);
      return {
        ok: true,
        result: {
          success: true,
          storyId,
          workflowId,
          executionId: run.gcpWorkflowExecution,
          recipients: dispatch.data?.delivery.recipients.map(({ email }) => email) ?? [],
        },
      };
    }
  };
  if (params.retry) {
    const recovered = await reconcile();
    if (recovered) return recovered;
  }

  let workflowResult: SelfPrintWorkflowSuccessResponse;
  try {
    const includeAuthorEmail = params.includeStoryAuthorEmail ?? true;
    const recipients = includeAuthorEmail
      ? params.recipients
      : [{ email: params.requestedByEmail }, ...params.recipients];
    const workflowResponse = await sgwFetch('/print/self-service', {
      method: 'POST',
      signal: AbortSignal.timeout(25_000),
      body: JSON.stringify({
        storyId,
        workflowId,
        recipients: recipients.length ? recipients : undefined,
        includeAuthorEmail,
        locale: params.locale,
        generateCMYK: params.generateCMYK,
        premiumBook: params.premiumBook,
        metadata: {
          requestSource: 'webapp',
          protectDispatch: true,
          requestedByAuthorId: params.requestedByAuthorId,
          requestedByEmail: params.requestedByEmail,
        },
      }),
    });

    const parsed = (await workflowResponse.json()) as SelfPrintWorkflowResponse;
    if (
      (!workflowResponse.ok || !parsed.success || !parsed.executionId) &&
      (params.retry ||
        workflowResponse.status >= 500 ||
        [408, 409, 425, 429].includes(workflowResponse.status) ||
        (parsed.success && !parsed.executionId))
    ) {
      return (await reconcile()) ?? { ok: false, retryable: true };
    }

    if (!workflowResponse.ok || !parsed.success) {
      console.error('Self-print workflow enqueue failed', {
        storyId,
        status: workflowResponse.status,
      });

      await compensateProductGeneration(workflowId, 'queue', 'workflow_enqueue_failed');
      return { ok: false };
    }

    workflowResult = parsed;
  } catch (error) {
    console.error('Self-print workflow threw', { storyId, error });
    return (await reconcile()) ?? { ok: false, retryable: true };
  }

  await markProductGenerationQueued(workflowId, workflowResult.executionId);

  console.info('[SelfPrint] Workflow queued', {
    workflowRef: analyticsReference(workflowId),
    recipientCount: workflowResult.recipients.length,
  });
  return { ok: true, result: workflowResult };
}
