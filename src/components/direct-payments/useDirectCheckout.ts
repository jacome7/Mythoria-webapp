'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { observeCheckout } from '@/lib/analytics/checkout-signal-client';
import {
  CheckoutError,
  checkoutReturnPath,
  directQuote,
  getDirectCheckout,
  matchesCheckout,
  removeCheckout,
  saveCheckout,
  saveConfirmedCheckout,
  startCheckout,
  type CheckoutAction,
  type CheckoutInput,
  type DirectQuote,
  type PendingCheckout,
} from './checkout-client';

export function useDirectCheckout(input: CheckoutInput | null) {
  const locale = useLocale();
  const t = useTranslations('DirectPayments');
  const tRecovery = useTranslations('Recovery');
  const serialized = input ? JSON.stringify(input) : null;
  const pendingRequest = useRef<PendingCheckout | null>(null);
  const submitting = useRef(false);
  const [quoted, setQuoted] = useState<{ key: string; quote: DirectQuote }>();
  const [failure, setFailure] = useState<{
    key: string;
    message: 'quoteError' | 'quoteChanged' | 'checkoutError' | 'orderSelectionChanged';
  }>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const quote = quoted?.key === serialized ? quoted.quote : undefined;
  const product = input?.product;
  useEffect(() => {
    // Audio and edit screens prefetch prices even if an offer isn't shown.
    if (
      quote &&
      !quote.id &&
      (product === 'ebook' || product === 'premium_ebook' || product === 'self_print')
    )
      observeCheckout({ name: 'view_item', product });
  }, [product, quote]);
  const error =
    failure?.key !== serialized
      ? undefined
      : failure.message === 'orderSelectionChanged'
        ? tRecovery(failure.message)
        : t(failure.message);

  useEffect(() => {
    pendingRequest.current = null;
  }, [serialized]);

  useEffect(() => {
    if (!serialized) return;
    const controller = new AbortController();
    const selection: CheckoutInput = JSON.parse(serialized);
    const recoveryId = new URLSearchParams(location.search).get('recoverOrder');
    const loadQuote = async () => {
      if (!recoveryId) return directQuote(selection, controller.signal);
      const { order, balanceCents } = await getDirectCheckout(recoveryId, controller.signal);
      if (!matchesCheckout(selection, order)) throw new CheckoutError('recovery_mismatch');
      return { ...order, balanceCents: balanceCents ?? Number.NaN };
    };
    void loadQuote()
      .then((result) => {
        if (!controller.signal.aborted) setQuoted({ key: serialized, quote: result });
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          observeCheckout({
            name: 'checkout_error',
            product: selection.product,
            code:
              reason instanceof CheckoutError && reason.code === 'recovery_mismatch'
                ? 'recovery_mismatch'
                : 'quote',
          });
          setFailure({
            key: serialized,
            message:
              reason instanceof CheckoutError && reason.code === 'recovery_mismatch'
                ? 'orderSelectionChanged'
                : 'quoteError',
          });
        }
      });
    return () => controller.abort();
  }, [serialized, refresh]);

  const retryQuote = () => {
    setFailure(undefined);
    setQuoted(undefined);
    setRefresh((version) => version + 1);
  };

  const purchase = async (action: CheckoutAction) => {
    if (!input || !serialized || !quote || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      const currentAction = {
        ...action,
        returnTo: action.returnTo ?? `${location.pathname}${location.search}`,
      };
      const recoveryId = new URLSearchParams(location.search).get('recoverOrder') ?? quote.id;
      if (recoveryId) {
        let { order, checkoutUrl } = await getDirectCheckout(recoveryId);
        // Reconfirm the exact destination before reopening a hosted print session.
        if (
          currentAction.kind === 'print' &&
          order.status === 'pending_payment' &&
          matchesCheckout(input, order)
        ) {
          ({ order, checkoutUrl } = await startCheckout({
            input,
            action: currentAction,
            requestKey: order.requestKey,
            returnPath: `/${locale}/payment-return?request=${order.requestKey}`,
            expected: {
              priceCents: order.priceCents,
              walletCents: order.walletCents,
              stripeCents: order.stripeCents,
            },
          }));
        }
        if (!matchesCheckout(input, order)) throw new CheckoutError('recovery_mismatch');
        if (
          order.status === 'ready' ||
          order.status === 'pending_payment' ||
          order.dispatchPending
        ) {
          saveConfirmedCheckout(
            {
              input,
              action: currentAction,
              requestKey: order.requestKey,
              returnPath: checkoutReturnPath(locale, order.id),
            },
            order,
            locale,
          );
        }
        location.assign(checkoutUrl ?? checkoutReturnPath(locale, order.id));
        return;
      }
      if (
        pendingRequest.current &&
        JSON.stringify(pendingRequest.current.action) !== JSON.stringify(currentAction)
      ) {
        pendingRequest.current = null;
      }
      const requestKey = pendingRequest.current?.requestKey ?? crypto.randomUUID();
      const returnPath = `/${locale}/payment-return?request=${requestKey}`;
      const pending = pendingRequest.current ?? {
        input,
        action: currentAction,
        returnPath,
        requestKey,
        expected: {
          priceCents: quote.priceCents,
          walletCents: quote.walletCents,
          stripeCents: quote.stripeCents,
        },
      };
      pendingRequest.current = pending;
      saveCheckout(pending);
      const { order, checkoutUrl } = await startCheckout(pending);
      const localReturn = saveConfirmedCheckout(pending, order, locale);
      location.assign(checkoutUrl || localReturn);
    } catch (reason) {
      observeCheckout({
        name: 'checkout_error',
        product: input.product,
        code:
          reason instanceof CheckoutError &&
          (reason.code === 'quote_changed' || reason.code === 'recovery_mismatch')
            ? reason.code
            : 'checkout',
      });
      if (reason instanceof CheckoutError && reason.code === 'quote_changed') {
        if (pendingRequest.current) removeCheckout(pendingRequest.current.requestKey);
        pendingRequest.current = null;
        retryQuote();
        setFailure({ key: serialized, message: 'quoteChanged' });
      } else if (
        reason instanceof CheckoutError &&
        ['recovery_mismatch', 'direct_checkout_conflict', 'print_selection_changed'].includes(
          reason.code ?? '',
        )
      ) {
        setFailure({ key: serialized, message: 'orderSelectionChanged' });
      } else {
        setFailure({ key: serialized, message: 'checkoutError' });
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return { quote, busy, error, retryQuote, purchase };
}
