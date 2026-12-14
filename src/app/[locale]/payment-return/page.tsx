'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { RedirectToSignIn, Show, useAuth } from '@clerk/nextjs';
import JobProgressModal from '@/components/JobProgressModal';
import StoryGenerationProgress from '@/components/StoryGenerationProgress';
import { printOrdersPath, printOrderPath } from '@/lib/print/order-links';
import { isDirectPackProduct } from '@/lib/direct-payments/catalog';
import {
  bookReviewPath,
  CheckoutError,
  checkoutRequest,
  formatEuros,
  getDirectCheckout,
  loadCheckout,
  loadCheckoutLink,
  matchesCheckout,
  removeCheckout,
  type CheckoutStatus,
  type DirectOrder,
  type PendingCheckout,
} from '@/components/direct-payments/checkout-client';
import { completeCheckout } from '@/components/direct-payments/complete-checkout';
import { forgetWhispererDraft } from '@/lib/story-whisperer/draft-pointer';
import { conversions } from '@/lib/openai-ads/events';
import { trackOpenAiAdsEvent } from '@/lib/openai-ads/pixel';

export default function PaymentReturnPage() {
  return (
    <Suspense>
      <Show when="signed-out">
        <RedirectToSignIn />
      </Show>
      <Show when="signed-in">
        <PaymentReturnRoute />
      </Show>
    </Suspense>
  );
}

function PaymentReturnRoute() {
  const search = useSearchParams();
  const orderId = search.get('directOrderId') ?? '';
  const cancelled = search.get('directPayment') === 'cancel';
  const stripeReturn = search.has('request');
  return (
    <PaymentReturn
      key={orderId}
      orderId={orderId}
      cancelled={cancelled}
      stripeReturn={stripeReturn}
    />
  );
}

function isBook(order: DirectOrder | undefined) {
  return order?.product === 'ebook' || order?.product === 'premium_ebook';
}

function getDestination(
  locale: string,
  order: DirectOrder,
  pending: PendingCheckout | undefined,
  result: Record<string, unknown> | undefined,
) {
  const { actionId, product, targetId, status } = order;
  const ready = !result && (status === 'ready' || order.dispatchPending);
  const query = ready ? `?recoverOrder=${encodeURIComponent(order.id)}` : '';
  if (targetId) {
    if (product === 'ebook' || product === 'premium_ebook')
      return bookReviewPath(locale, targetId, order.id);
    if (product === 'audiobook') return `/${locale}/stories/listen/${targetId}${query}`;
    if (product === 'self_print') {
      const runId = actionId ?? result?.runId;
      const run = typeof runId === 'string' ? `?run=${encodeURIComponent(runId)}` : '';
      return `/${locale}/self-print/${targetId}${ready ? query : run}`;
    }
    if (product === 'print') {
      if (ready) return `/${locale}/stories/print/${targetId}${query}`;
      const printId = actionId ?? result?.printRequestId;
      return typeof printId === 'string'
        ? printOrderPath(locale, printId)
        : printOrdersPath(locale);
    }
  }
  if (pending?.action.kind === 'translate' && typeof result?.storyId === 'string')
    return `/${locale}/stories/read/${result.storyId}`;
  const path = pending?.action.returnTo ?? loadCheckoutLink(order.id);
  return path?.startsWith(`/${locale}/`) ? path : `/${locale}/my-stories`;
}

function PaymentReturn({
  orderId,
  cancelled,
  stripeReturn,
}: {
  orderId: string;
  cancelled: boolean;
  stripeReturn: boolean;
}) {
  const { userId } = useAuth();
  const locale = useLocale();
  const t = useTranslations('DirectPayments');
  const recovery = useTranslations('Recovery');
  const [pending, setPending] = useState<PendingCheckout>();
  const [order, setOrder] = useState<DirectOrder>();
  const [retry, setRetry] = useState(0);
  const [message, setMessage] = useState('confirming');
  const [checkoutUrl, setCheckoutUrl] = useState<string>();
  const [result, setResult] = useState<Record<string, unknown>>();
  const [jobDismissed, setJobDismissed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    async function run() {
      try {
        const { order, checkoutUrl } = await getDirectCheckout(orderId, controller.signal);
        if (controller.signal.aborted) return;
        setOrder(order);
        setCheckoutUrl(checkoutUrl ?? undefined);
        if (order.status === 'pending_payment') {
          if (cancelled || !stripeReturn || attempts >= 20 || checkoutUrl) {
            setMessage(cancelled ? 'cancelled' : 'paymentPending');
          } else {
            attempts += 1;
            timer = setTimeout(run, 1500);
          }
          return;
        }

        if (order.status !== 'ready' && order.status !== 'consumed') {
          removeCheckout(order.requestKey);
          setMessage(order.status === 'refunded' ? 'refunded' : 'expired');
          return;
        }
        if (order.printTicketPending) {
          setMessage('printTicketPending');
          return;
        }
        if (order.printOrderAvailable === false) {
          setMessage('startError');
          return;
        }

        const saved = loadCheckout(order.requestKey);
        const draft =
          saved &&
          (!saved.orderId || saved.orderId === order.id) &&
          matchesCheckout(saved.input, order)
            ? saved
            : undefined;
        setPending(draft);
        const editPack = isDirectPackProduct(order.product);
        if (order.status === 'consumed' && !order.dispatchPending && (!editPack || !draft)) {
          setMessage(editPack ? 'editsReady' : 'completed');
          return;
        }

        if (!draft || ((order.status === 'ready' || order.dispatchPending) && draft.result)) {
          setMessage(
            order.dispatchPending ? 'dispatchReady' : order.restoredAt ? 'retryReady' : 'ready',
          );
          return;
        }

        setMessage('starting');
        const completed = await completeCheckout(draft, order.id);
        if (draft.action.kind === 'ebook' && userId)
          forgetWhispererDraft(userId, draft.action.storyId, true);
        if (!controller.signal.aborted) setResult(completed);
      } catch (error) {
        if (!controller.signal.aborted)
          setMessage(
            error instanceof CheckoutError && error.code === 'print_ticket_pending'
              ? 'printTicketPending'
              : error instanceof CheckoutError && error.code === 'product_launch_options_changed'
                ? 'dispatchReady'
                : 'startError',
          );
      }
    }

    if (orderId && userId) void run();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [cancelled, orderId, retry, stripeReturn, userId]);

  function refresh() {
    setResult(undefined);
    setMessage('confirming');
    setRetry((value) => value + 1);
  }

  async function resume() {
    setMessage('confirming');
    try {
      const checkout = await checkoutRequest<CheckoutStatus>(
        `/api/direct-payments/orders/${encodeURIComponent(orderId)}`,
        {},
      );
      if (checkout.checkoutUrl) location.assign(checkout.checkoutUrl);
      else refresh();
    } catch {
      setMessage('startError');
    }
  }

  async function cancel() {
    setMessage('confirming');
    try {
      await checkoutRequest(
        `/api/direct-payments/orders/${encodeURIComponent(orderId)}/cancel`,
        {},
      );
      refresh();
    } catch {
      setMessage('startError');
    }
  }

  async function recoverPrint() {
    setMessage('starting');
    try {
      const { request, adEventId } = await checkoutRequest<{
        request: { id: string; copies: number };
        adEventId?: string;
      }>('/api/print-requests/checkout', { recover: { directOrderId: orderId } });
      setResult({ printRequestId: request.id });
      if (adEventId) {
        const conversion = conversions.printOrderRequested(request.id, request.copies);
        trackOpenAiAdsEvent({ ...conversion, eventId: adEventId });
      }
    } catch (error) {
      if (error instanceof CheckoutError && error.code === 'print_intent_not_found') {
        refresh();
      } else {
        setMessage('printTicketRetryFailed');
      }
    }
  }

  const paymentHistory = `/${locale}/credits-and-payments`;
  if (
    order?.targetId &&
    isBook(order) &&
    (result || (order.status === 'consumed' && message === 'completed'))
  ) {
    return (
      <StoryGenerationProgress
        storyId={order.targetId}
        premiumBook={order.product === 'premium_ebook'}
        paymentHistoryUrl={paymentHistory}
        retryUrl={bookReviewPath(locale, order.targetId, order.id)}
      />
    );
  }

  const ready = ['ready', 'retryReady', 'dispatchReady'].includes(message);
  const pendingPayment = message === 'paymentPending' || message === 'cancelled';
  const printTicketPending =
    message === 'printTicketPending' || message === 'printTicketRetryFailed';
  const resumeLabel =
    pendingPayment && order
      ? t('resumeAmount', { amount: formatEuros(order.stripeCents, locale) })
      : t('resume');
  const completed = Boolean(result) || message === 'completed' || message === 'editsReady';
  const action = pending?.action;
  const destination = order && getDestination(locale, order, pending, result);
  const printOptions =
    ready && order?.product === 'print' && order.options && 'format' in order.options
      ? order.options
      : undefined;
  const printFormat =
    printOptions?.format === 'square'
      ? 'pricing.square'
      : printOptions?.format === 'hardcover'
        ? 'pricing.hardcover'
        : 'pricing.softcover';
  const statusText = completed
    ? message === 'editsReady'
      ? recovery('editsReady')
      : order?.product === 'self_print'
        ? recovery('pdfPurchased')
        : t('submitted')
    : ready
      ? recovery(message === 'retryReady' || message === 'dispatchReady' ? message : 'ready')
      : t(orderId ? message : 'startError');

  return (
    <div className="mx-auto my-12 w-full max-w-xl space-y-4 rounded-2xl border border-base-300 bg-base-100 p-6 sm:p-8">
      <h1 className="text-2xl font-bold">{t('checkout')}</h1>
      <p role="status">{statusText}</p>
      {printOptions && (
        <p>
          {recovery('printSelection', {
            format: t(printFormat),
            count: printOptions.copies,
            delivery: recovery(printOptions.delivery),
          })}
        </p>
      )}
      {typeof result?.jobId === 'string' && !jobDismissed && (
        <JobProgressModal
          isOpen
          jobId={result.jobId}
          jobType={action?.kind === 'image_edit' ? 'image_edit' : 'text_edit'}
          onClose={() => setJobDismissed(true)}
          onComplete={() => setJobDismissed(true)}
        />
      )}
      <div className="flex flex-wrap gap-3">
        {pendingPayment &&
          (checkoutUrl ? (
            <a className="btn btn-primary" href={checkoutUrl}>
              {resumeLabel}
            </a>
          ) : (
            <button type="button" className="btn btn-outline" onClick={resume}>
              {resumeLabel}
            </button>
          ))}
        {pendingPayment && (cancelled || checkoutUrl) && (
          <button type="button" className="btn btn-outline" onClick={cancel}>
            {t('cancelPayment')}
          </button>
        )}
        {orderId && (message === 'startError' || message === 'paymentPending') && (
          <button type="button" className="btn btn-outline" onClick={refresh}>
            {t('retry')}
          </button>
        )}
        {printTicketPending && (
          <button type="button" className="btn btn-primary" onClick={recoverPrint}>
            {t('retry')}
          </button>
        )}
        {destination &&
          (ready || completed || (order?.dispatchPending && message === 'startError')) && (
            <Link className="btn btn-primary" href={destination}>
              {ready || (order?.dispatchPending && message === 'startError')
                ? recovery(
                    message === 'retryReady' || message === 'dispatchReady'
                      ? 'retryPurchase'
                      : isBook(order)
                        ? 'reviewBook'
                        : 'resumePurchase',
                  )
                : order?.product === 'self_print'
                  ? recovery('viewPdf')
                  : t('continue')}
            </Link>
          )}
        <Link
          className="btn btn-ghost h-auto min-h-11 max-w-full py-2 text-center whitespace-normal"
          href={paymentHistory}
        >
          {t('paymentHistory')}
        </Link>
      </div>
    </div>
  );
}
