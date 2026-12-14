'use client';

import { CheckoutActionLabel } from '@/components/direct-payments/CheckoutActionLabel';
import { createTranslationCopy } from './direct-payments/translation-copy';
import ModalPortal from '@/components/ModalPortal';
import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Globe, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/routing';
import JobProgressModal from './JobProgressModal';
import { createTranslateJob } from '@/utils/async-job-api';
import { useDirectPayments } from './direct-payments/DirectPaymentsProvider';
import { DirectEditPrice, useEditPurchase } from './direct-payments/DirectEditPrice';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  storyId: string;
  currentLanguage: string;
  onRedirectToRead: (storyId: string) => void; // invoked after success when user closes success dialog
}

export default function TranslateFullStoryModal({
  isOpen,
  onClose,
  storyId,
  currentLanguage,
  onRedirectToRead,
}: Props) {
  const tModal = useTranslations('TranslateFullStoryModal');
  const tDirect = useTranslations('DirectPayments');
  const directPayments = useDirectPayments();
  const tStep4 = useTranslations('StorySteps.step4');
  const [languages, setLanguages] = useState<Array<{ value: string; label: string }>>([]);
  const [targetLocale, setTargetLocale] = useState<string>('');
  const [duplicate, setDuplicate] = useState(true);
  const [creditInfo, setCreditInfo] = useState<{
    canEdit: boolean;
    totalCredits: number;
    currentBalance: number;
    freeEdits?: number;
    paidEdits?: number;
    chapterCount?: number;
  } | null>(null);
  const editPurchase = useEditPurchase(
    directPayments && isOpen,
    'text_edits',
    creditInfo?.chapterCount ?? 0,
  );
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState<boolean>(false);
  const [creating, setCreating] = useState<boolean>(false);

  // job progress
  const [jobId, setJobId] = useState<string | null>(null);
  const [showProgress, setShowProgress] = useState(false);
  // final story id after optional duplication
  const [resultStoryId, setResultStoryId] = useState<string | null>(null);

  const [pendingCopy, setPendingCopy] = useState<{
    id: string;
    source: string;
    language: string;
  } | null>(null);

  // load languages from messages
  useEffect(() => {
    const init = () => {
      if (!isOpen) return;
      try {
        const opts = tStep4.raw('languageOptions') as Array<{ value: string; label: string }>;
        setLanguages(opts);
        setTargetLocale('');
        setDuplicate(true);
        setPendingCopy(null);
      } catch {
        // fallback empty
        setLanguages([]);
      }
    };
    init();
  }, [isOpen, tStep4, currentLanguage, storyId]);

  // fetch credit info when open
  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    const run = async () => {
      setCreditInfo(null);
      setChecking(true);
      setError(null);
      try {
        const resp = await fetch('/api/ai-edit/check-full-story-credits', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ storyId }),
          signal: controller.signal,
        });
        const data = await resp.json();
        if (controller.signal.aborted) return;
        if (resp.ok && data?.success && data.chapterCount > 0) {
          setCreditInfo({
            canEdit: data.canEdit,
            totalCredits: data.totalCredits,
            currentBalance: data.currentBalance,
            freeEdits: data.freeEdits,
            paidEdits: data.paidEdits,
            chapterCount: data.chapterCount,
          });
        } else {
          setError(tModal('errors.unableToCheckCredits'));
        }
      } catch {
        if (!controller.signal.aborted) setError(tModal('errors.unableToCheckCredits'));
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    };
    void run();
    return () => controller.abort();
  }, [isOpen, storyId, tModal]);

  const insufficientCredits = useMemo(() => {
    if (!creditInfo) return false;
    return creditInfo.totalCredits > creditInfo.currentBalance;
  }, [creditInfo]);

  const targetEqualsCurrent = Boolean(targetLocale) && targetLocale === currentLanguage;

  const busy = creating || showProgress || editPurchase.checkout.busy;
  const startTranslation = async () => {
    if (busy || checking || (directPayments && !editPurchase.ready)) return;
    setError(null);
    if (!targetLocale || targetEqualsCurrent) {
      setError(tModal('errors.selectDifferentLanguage'));
      return;
    }
    if (!creditInfo) {
      setError(tModal('errors.unableToCheckCredits'));
      return;
    }
    if (!directPayments && insufficientCredits) {
      // Disable by UI guards anyway
      return;
    }

    if (directPayments && editPurchase.packs > 0) {
      await editPurchase.checkout.purchase({
        kind: 'translate',
        storyId,
        body: { targetLocale },
        duplicate,
      });
      return;
    }

    setCreating(true);
    try {
      let effectiveStoryId = storyId;
      if (duplicate) {
        if (pendingCopy?.source === storyId && pendingCopy.language === targetLocale) {
          effectiveStoryId = pendingCopy.id;
        } else {
          effectiveStoryId = await createTranslationCopy(storyId);
          setPendingCopy({ source: storyId, language: targetLocale, id: effectiveStoryId });
        }
      }

      // remember which story we are translating to redirect after completion
      setResultStoryId(effectiveStoryId);

      const job = await createTranslateJob({ storyId: effectiveStoryId, targetLocale });
      if (job.success === true && typeof job.jobId === 'string' && job.jobId.trim()) {
        setPendingCopy(null);
        setJobId(job.jobId);
        setShowProgress(true);
      } else {
        throw new Error('Failed to create translation job');
      }
    } catch {
      setError(tModal('errors.unableToStart'));
      if (directPayments) editPurchase.refresh();
    } finally {
      setCreating(false);
    }
  };

  const handleJobComplete = () => {
    setShowProgress(false);
    setJobId(null);
    // credits are deducted by backend workflow per existing pattern
    onClose();
    // Let parent handle redirect (keeping UI locale)
    onRedirectToRead(resultStoryId || storyId);
    setResultStoryId(null);
  };

  const handleJobError = (msg: string) => {
    setShowProgress(false);
    setJobId(null);
    setError(msg || tModal('errors.failed'));
  };

  if (!isOpen) return null;

  return (
    <ModalPortal>
      <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="translate-title"
          className="bg-white rounded-xl max-w-lg w-full max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 p-4 sm:p-6 border-b border-gray-200">
            <div className="flex items-center space-x-3">
              <div className="shrink-0 w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center">
                <Globe className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <h2 id="translate-title" className="text-lg font-semibold text-gray-900">
                  {tModal('title')}
                </h2>
                <p className="text-sm text-gray-600">
                  {tModal('currentLanguage', {
                    lang:
                      languages.find((o) => o.value === currentLanguage)?.label ?? currentLanguage,
                  })}
                </p>
              </div>
            </div>
            <button
              disabled={busy}
              aria-label={tModal('cancel')}
              onClick={onClose}
              className="shrink-0 w-10 h-10 rounded-lg border border-gray-200 flex items-center justify-center hover:bg-gray-50 transition-colors"
            >
              <X className="w-4 h-4 text-gray-600" />
            </button>
          </div>

          {/* Content */}
          <div className="p-4 sm:p-6 space-y-4">
            {/* Target language */}
            <div>
              <label
                htmlFor="translation-target"
                className="block text-sm font-medium text-gray-700 mb-1"
              >
                {tModal('targetLanguage')}
              </label>
              <select
                id="translation-target"
                disabled={busy}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                value={targetLocale}
                onChange={(e) => setTargetLocale(e.target.value)}
              >
                <option value="" disabled>
                  {tModal('chooseLanguage')}
                </option>
                {languages.map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    disabled={opt.value === currentLanguage}
                  >
                    {opt.label}
                  </option>
                ))}
              </select>
              {targetEqualsCurrent && (
                <p className="text-xs text-red-600 mt-1">
                  {tModal('errors.selectDifferentLanguage')}
                </p>
              )}
            </div>

            <fieldset disabled={busy} className="space-y-1">
              <legend className="text-sm font-medium">{tModal('destination')}</legend>
              {[true, false].map((copy) => (
                <label
                  key={String(copy)}
                  className="flex items-center gap-2 min-h-11 text-sm cursor-pointer"
                >
                  <input
                    type="radio"
                    name="translation-output"
                    className="radio radio-sm radio-primary shrink-0"
                    checked={duplicate === copy}
                    onChange={() => setDuplicate(copy)}
                  />
                  {tModal(copy ? 'duplicateLabel' : 'replaceLabel')}
                </label>
              ))}
              <p
                aria-live="polite"
                className={duplicate ? 'text-sm text-gray-600' : 'text-sm font-semibold text-error'}
              >
                {duplicate ? tModal('duplicateOn') : tModal('duplicateOff')}
              </p>
            </fieldset>

            {/* Cost */}
            {directPayments ? (
              <>
                {creditInfo && (
                  <p className="text-sm">
                    {tModal('chapterCost', { count: creditInfo.chapterCount ?? 0 })}
                  </p>
                )}
                {(checking || creditInfo) && <DirectEditPrice offer={editPurchase} />}
              </>
            ) : (
              creditInfo && (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-sm text-blue-900">
                  <div className="font-medium mb-1">{tModal('cost.title')}</div>
                  <div className="space-y-1">
                    <div>
                      {tModal('cost.total', {
                        count: creditInfo.chapterCount ?? 0,
                        credits: creditInfo.totalCredits,
                      })}
                    </div>
                    {typeof creditInfo.freeEdits === 'number' && creditInfo.freeEdits > 0 && (
                      <div>{tModal('cost.freeEdits', { count: creditInfo.freeEdits })}</div>
                    )}
                    {typeof creditInfo.paidEdits === 'number' && creditInfo.paidEdits > 0 && (
                      <div>{tModal('cost.paidEdits', { count: creditInfo.paidEdits })}</div>
                    )}
                    <div>{tModal('cost.balance', { credits: creditInfo.currentBalance })}</div>
                  </div>
                </div>
              )
            )}

            {/* Error */}
            {error && (
              <div
                role="alert"
                className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-start gap-2 text-sm text-red-700"
              >
                <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="p-4 sm:p-6 border-t border-gray-200 flex flex-wrap gap-2 justify-end">
            <button
              disabled={busy}
              onClick={onClose}
              className="px-4 py-2 text-gray-700 hover:text-gray-900"
            >
              {tModal('cancel')}
            </button>
            {!directPayments && insufficientCredits ? (
              <Link
                href="/pricing#buy-credits"
                className="px-5 py-2 rounded-lg bg-yellow-500 text-white hover:bg-yellow-600"
              >
                {tModal('buyCredits')}
              </Link>
            ) : (
              <button
                onClick={startTranslation}
                disabled={
                  checking ||
                  busy ||
                  !creditInfo ||
                  !Boolean(targetLocale) ||
                  targetEqualsCurrent ||
                  (directPayments && !editPurchase.ready)
                }
                className="px-5 py-2 rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed"
              >
                {creating ? (
                  tModal('processing')
                ) : directPayments && editPurchase.packs > 0 ? (
                  <CheckoutActionLabel
                    quote={editPurchase.checkout.quote}
                    fallback={tDirect('addEditsAndContinue')}
                  />
                ) : (
                  tModal(duplicate ? 'translate' : 'replaceAction')
                )}
              </button>
            )}
          </div>
        </div>

        {/* Progress */}
        {showProgress && (
          <JobProgressModal
            isOpen={showProgress}
            onClose={() => {
              setShowProgress(false);
              setJobId(null);
            }}
            jobId={jobId}
            jobType="text_edit"
            onComplete={handleJobComplete}
            onError={handleJobError}
          />
        )}
      </div>
    </ModalPortal>
  );
}
