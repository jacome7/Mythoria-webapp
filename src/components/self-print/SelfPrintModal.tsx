'use client';

import ModalPortal from '@/components/ModalPortal';
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, Info, Mail, Shield, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/routing';
import { CheckoutPrice } from '@/components/direct-payments/DirectPrice';
import { CheckoutActionLabel } from '@/components/direct-payments/CheckoutActionLabel';
import { useDirectCheckout } from '@/components/direct-payments/useDirectCheckout';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const parseEmails = (value: string): string[] =>
  value
    .split(/[\s,;]+/)
    .map((email) => email.trim())
    .filter(Boolean);

const dedupeEmails = (emails: string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const email of emails) {
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(email);
  }
  return result;
};

interface SelfPrintModalProps {
  isOpen: boolean;
  storyId?: string;
  storyTitle?: string;
  onClose: () => void;

  recoveringPaidOrder?: boolean;
}

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

export function SelfPrintModal({
  isOpen,
  storyId,
  storyTitle,
  onClose,

  recoveringPaidOrder = false,
}: SelfPrintModalProps) {
  const t = useTranslations('SelfPrintModal');

  const checkout = useDirectCheckout(
    isOpen && storyId ? { product: 'self_print', targetId: storyId } : null,
  );
  const [loadState, setLoadState] = useState<LoadState>('idle');
  const [loadError, setLoadError] = useState<string | null>(null);

  const [accountEmail, setAccountEmail] = useState<string>('');
  const [additionalEmailsInput, setAdditionalEmailsInput] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [existingPurchase, setExistingPurchase] = useState<{
    runId: string;
    status: string;
  } | null>(null);
  const [orderAgain, setOrderAgain] = useState(false);

  const resetState = useCallback(() => {
    setLoadState('idle');
    setLoadError(null);

    setAccountEmail('');
    setAdditionalEmailsInput('');
    setSubmitError(null);
    setIsSubmitting(false);

    setExistingPurchase(null);
    setOrderAgain(false);
  }, []);

  useEffect(() => {
    if (isOpen && storyId) {
      const controller = new AbortController();
      const { signal } = controller;
      const load = async () => {
        setLoadState('loading');
        setLoadError(null);
        try {
          const [authorResp, purchaseResp] = await Promise.all([
            fetch('/api/auth/me', { signal }),
            recoveringPaidOrder
              ? null
              : fetch(`/api/stories/${storyId}/self-print`, { signal, cache: 'no-store' }),
          ]);
          if (signal.aborted) return;

          if (authorResp.ok) {
            const authorData = (await authorResp.json()) as { email?: string };
            setAccountEmail(authorData.email || '');
          } else if (authorResp.status === 401) {
            setAccountEmail('');
          } else {
            throw new Error('author_request_failed');
          }

          if (purchaseResp?.ok) {
            const data = (await purchaseResp.json()) as {
              purchase?: { runId: string; status: string } | null;
            };
            if (!signal.aborted) setExistingPurchase(data.purchase ?? null);
          } else if (purchaseResp && purchaseResp.status !== 401) {
            throw new Error('purchase_request_failed');
          }
          if (!signal.aborted) setLoadState('ready');
        } catch (error) {
          if (signal.aborted) return;
          console.error('Failed to load self-print prerequisites', error);
          setLoadState('error');
          setLoadError(t('errors.loadFailed'));
        }
      };
      load();
      return () => controller.abort();
    } else if (!isOpen) {
      resetState();
    }
  }, [isOpen, storyId, recoveringPaidOrder, resetState, t]);
  const hasAuthorEmail = Boolean(accountEmail?.trim());

  const canSubmit =
    Boolean(storyId) &&
    loadState === 'ready' &&
    !isSubmitting &&
    hasAuthorEmail &&
    Boolean(checkout.quote) &&
    !checkout.busy;

  const showModal = isOpen && storyId;
  if (!showModal) {
    return null;
  }

  const handleSubmit = async () => {
    if (!storyId || !canSubmit) {
      return;
    }
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const parsedEmails = dedupeEmails(parseEmails(additionalEmailsInput));
      const invalidEmails = parsedEmails.filter((email) => !EMAIL_REGEX.test(email));
      if (invalidEmails.length) {
        setSubmitError(
          t('errors.invalidEmails', {
            emails: invalidEmails.join(', '),
          }),
        );
        return;
      }

      await checkout.purchase({ kind: 'self_print', storyId, body: { emails: parsedEmails } });
    } catch (error) {
      console.error('Failed to queue self-print workflow', error);
      setSubmitError(t('errors.generic'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const renderLoading = () => (
    <div className="flex flex-col items-center justify-center py-12 text-center space-y-3">
      <span className="loading loading-spinner loading-lg text-primary"></span>
      <p className="font-medium">{t('loading.title')}</p>
      <p className="text-sm text-base-content/70">{t('loading.subtitle')}</p>
    </div>
  );

  const renderError = () => (
    <div className="flex flex-col items-center justify-center py-12 text-center space-y-3">
      <AlertTriangle className="w-10 h-10 text-error" />
      <p className="font-medium">{loadError || t('errors.loadFailed')}</p>
      <button className="btn btn-primary btn-sm" onClick={handleClose}>
        {t('actions.close')}
      </button>
    </div>
  );

  const renderExistingPurchase = () =>
    existingPurchase && (
      <div className="space-y-4">
        <p>
          {t(
            existingPurchase.status === 'completed'
              ? 'recovery.previousPurchase'
              : 'recovery.preparing',
          )}
        </p>
        <Link
          href={`/self-print/${storyId}?run=${existingPurchase.runId}`}
          className="btn btn-primary"
        >
          {t('recovery.open')}
        </Link>
        {existingPurchase.status === 'completed' && (
          <button type="button" className="btn btn-ghost" onClick={() => setOrderAgain(true)}>
            {t('recovery.newOrder')}
          </button>
        )}
      </div>
    );

  const renderForm = () => (
    <div className="space-y-6">
      <CheckoutPrice {...checkout} />

      <div className="space-y-4">
        <label className="form-control w-full">
          <div className="label justify-between">
            <span className="label-text font-medium">{t('emailSection.label')}</span>
            <span className="label-text-alt">{t('emailSection.optional')}</span>
          </div>
          <textarea
            rows={4}
            value={additionalEmailsInput}
            onChange={(event) => setAdditionalEmailsInput(event.target.value)}
            className="textarea textarea-bordered w-full"
            placeholder={t('emailSection.placeholder')}
          />
          <div className="mt-2 px-1 space-y-1">
            <p className="text-xs text-base-content/70 break-words">
              {t('emailSection.helper', { email: accountEmail || t('emailSection.yourAccount') })}
            </p>
            <p className="text-xs text-base-content/60 break-words">
              {t('emailSection.multiHelper')}
            </p>
          </div>
        </label>
        {!hasAuthorEmail && (
          <p className="text-xs text-error">{t('emailSection.accountMissing')}</p>
        )}
      </div>

      <div className="bg-base-200 rounded-lg p-4 space-y-3 text-sm">
        <div className="flex items-start gap-3">
          <Info className="w-5 h-5 text-primary mt-1 shrink-0" />
          <p className="break-words">{t('finePrint.deduction')}</p>
        </div>
        <div className="flex items-start gap-3">
          <Shield className="w-5 h-5 text-primary mt-1 shrink-0" />
          <p className="break-words">
            {t.rich('finePrint.support', {
              email: (chunks) => (
                <a href="mailto:support@mythoria.pt" className="link link-primary">
                  {chunks}
                </a>
              ),
            })}
          </p>
        </div>
      </div>

      {submitError && (
        <div className="alert alert-error">
          <AlertTriangle className="w-5 h-5" />
          <span>{submitError}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-3">
        <button className="btn btn-ghost flex-1" onClick={handleClose}>
          {t('actions.cancel')}
        </button>
        <button className="btn btn-primary flex-1" onClick={handleSubmit} disabled={!canSubmit}>
          {isSubmitting ? (
            <span className="loading loading-spinner loading-sm"></span>
          ) : (
            <>
              <Mail className="w-4 h-4" />
              <span>
                <CheckoutActionLabel quote={checkout.quote} fallback={t('actions.confirm')} />
              </span>
            </>
          )}
        </button>
      </div>
    </div>
  );

  return (
    <ModalPortal>
      <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="self-print-heading"
          className="bg-base-100 rounded-xl shadow-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto"
        >
          <div className="flex items-start justify-between border-b border-base-200 p-5">
            <div className="flex-1 min-w-0 mr-4">
              <div className="flex items-center gap-2">
                <Download className="text-primary shrink-0" />
                <h2 id="self-print-heading" className="text-lg font-semibold">
                  {t('title')}
                </h2>
              </div>
              {storyTitle && (
                <p className="text-sm text-base-content/70 mt-1 break-words">
                  {t('subtitle', { title: storyTitle })}
                </p>
              )}
            </div>
            <button
              className="btn btn-ghost btn-sm shrink-0"
              onClick={handleClose}
              aria-label={t('actions.close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5">
            {loadState === 'loading' && renderLoading()}
            {loadState === 'error' && renderError()}
            {loadState === 'ready' &&
              (existingPurchase && !orderAgain ? renderExistingPurchase() : renderForm())}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
