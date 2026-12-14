import { createTranslationCopy } from './translation-copy';
import { getGoogleAnalyticsContext } from '@/lib/analytics';
import { conversions } from '@/lib/openai-ads/events';
import { trackOpenAiAdsEvent } from '@/lib/openai-ads/pixel';
import { CheckoutError, saveCheckout, type PendingCheckout } from './checkout-client';

export async function completeCheckout(pending: PendingCheckout, orderId: string) {
  if (pending.result) return pending.result;

  const { action, requestKey } = pending;
  let storyId = action.storyId;
  const analyticsContext = await getGoogleAnalyticsContext();
  if (action.kind === 'translate' && action.duplicate !== false) {
    storyId = await createTranslationCopy(storyId);
    pending = { ...pending, action: { ...action, storyId, duplicate: false } };
    saveCheckout(pending);
  }

  const payment = { directOrderId: orderId, analyticsContext };
  const paths = {
    ebook: '/api/stories/complete',
    audiobook: `/api/stories/${storyId}/generate-audiobook`,
    self_print: `/api/stories/${storyId}/self-print`,
    print: '/api/print-requests/checkout',
    text_edit: '/api/jobs/text-edit',
    image_edit: '/api/jobs/image-edit',
    translate: '/api/jobs/translate-text',
    premium_edit: `/api/stories/${storyId}/premium/corrections`,
  };

  const edit =
    action.kind === 'text_edit' || action.kind === 'image_edit' || action.kind === 'translate';
  const body =
    action.kind === 'print'
      ? { checkout: { ...action.body, ...payment, intentId: requestKey } }
      : action.kind === 'premium_edit'
        ? action.body
        : edit
          ? { ...action.body, storyId }
          : { ...action.body, ...payment, storyId, idempotencyKey: requestKey };
  const response = await fetch(paths[action.kind], {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestKey },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || data.success === false) throw new CheckoutError(data.code ?? data.error);

  if (
    action.kind === 'translate' &&
    (data.success !== true || typeof data.jobId !== 'string' || !data.jobId.trim())
  ) {
    throw new CheckoutError('invalid_translation_job');
  }

  if (typeof data.adEventId === 'string') {
    const conversion =
      action.kind === 'ebook'
        ? conversions.storyLead(data.runId ?? '')
        : action.kind === 'audiobook'
          ? conversions.audiobookRequested(data.runId ?? '')
          : action.kind === 'self_print'
            ? conversions.selfPrintRequested(data.workflowId ?? '')
            : action.kind === 'print'
              ? conversions.printOrderRequested(
                  data.request?.id ?? '',
                  data.request?.copies ?? action.body.numberOfCopies ?? 1,
                )
              : null;
    if (conversion) trackOpenAiAdsEvent({ ...conversion, eventId: data.adEventId });
  }

  // Keep the result across reloads while removing instructions, recipient addresses and other inputs.
  const result = {
    storyId,
    runId: data.runId ?? data.workflowId,
    jobId: data.jobId,
    printRequestId: data.request?.id,
  };
  saveCheckout({ ...pending, action: { ...pending.action, body: {} }, result });
  return result;
}
