'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { PrintReviewLink } from '@/lib/print/order-links';
import type { PurchaserPrintOrder } from '@/lib/print/purchaser-orders';

type Props = {
  order: PurchaserPrintOrder;
  reviewLink?: PrintReviewLink;
  onChanged: () => void;
};

type Notice =
  | 'approved'
  | 'held'
  | 'urgentReview'
  | 'staleApproval'
  | 'previousReport'
  | 'unavailable'
  | 'submissionError';

export default function PrintProofReviewActions({ order, reviewLink, onChanged }: Props) {
  const t = useTranslations('PrintOrder.orders.review');
  const [selected, setSelected] = useState(reviewLink);
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const noticeElement = useRef<HTMLParagraphElement>(null);
  const focusForm = useRef(false);
  const version = order.proof?.version;
  const staleApproval =
    selected?.action === 'approve' && version !== undefined && selected.version !== version;
  const unavailableApproval = selected?.action === 'approve' && !order.canApproveProof;
  const active = selected && !staleApproval && !unavailableApproval ? selected : undefined;
  const canReport = Boolean(version) && order.reviewStatus !== 'objection' && notice !== 'held';

  useEffect(() => {
    if (active && focusForm.current) {
      formHeading.current?.focus();
      focusForm.current = false;
    }
  }, [active]);

  useEffect(() => {
    if (notice) noticeElement.current?.focus();
  }, [notice]);

  function choose(action: PrintReviewLink['action']) {
    if (!version) return;
    setNotice(undefined);
    setSelected({ action, version });
    setConfirmed(false);
    focusForm.current = true;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !active ||
      submitting.current ||
      (active.action === 'approve' ? !confirmed : !reason.trim())
    )
      return;
    submitting.current = true;
    setBusy(true);
    setNotice(undefined);

    try {
      const approval = active.action === 'approve';
      const response = await fetch(`/api/print-orders/${order.id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          approval
            ? { decision: 'approve', proofVersion: active.version, confirm: true }
            : { decision: 'object', proofVersion: active.version, reason: reason.trim() },
        ),
      });
      if (response.status === 401 || response.status === 404) {
        onChanged();
      } else if (response.status === 409) {
        setNotice('unavailable');
        onChanged();
      } else if (!response.ok) {
        setNotice('submissionError');
      } else {
        const { status } = await response.json();
        switch (status) {
          case 'approved':
            setNotice('approved');
            break;
          case 'held':
            setNotice('held');
            break;
          case 'urgent_review':
            setNotice('urgentReview');
            break;
          case 'stale_version':
            setNotice(approval ? 'staleApproval' : 'previousReport');
            break;
          default:
            setNotice('submissionError');
            return;
        }
        setSelected(undefined);
        setConfirmed(false);
        setReason('');
        onChanged();
      }
    } catch {
      setNotice('submissionError');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const message =
    notice ??
    (staleApproval
      ? 'staleApproval'
      : unavailableApproval
        ? order.reviewStatus === 'approved'
          ? 'approved'
          : 'unavailable'
        : undefined);

  return (
    <div className="space-y-3">
      {message && (
        <p
          ref={noticeElement}
          tabIndex={-1}
          role={message === 'submissionError' ? 'alert' : 'status'}
          className="rounded-box bg-base-200 p-3 text-sm"
        >
          {t(message)}
        </p>
      )}
      {!active ? (
        <div className="flex flex-wrap gap-2">
          {order.canApproveProof && message !== 'approved' && (
            <button type="button" className="btn btn-outline" onClick={() => choose('approve')}>
              {t(order.reviewStatus === 'window_ended' ? 'approveCurrent' : 'approve')}
            </button>
          )}
          {canReport && (
            <button type="button" className="btn btn-outline" onClick={() => choose('report')}>
              {t('report')}
            </button>
          )}
        </div>
      ) : (
        <form className="space-y-3 rounded-box border border-base-300 p-4" onSubmit={submit}>
          <h3 ref={formHeading} tabIndex={-1} className="font-semibold">
            {t(active.action === 'approve' ? 'approveTitle' : 'reportTitle', {
              version: active.version,
            })}
          </h3>
          <fieldset disabled={busy} className="space-y-3">
            {active.action === 'approve' ? (
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  className="checkbox checkbox-primary"
                  required
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                <span>{t('confirmText')}</span>
              </label>
            ) : (
              <label className="block space-y-2 text-sm">
                <span>{t('reason')}</span>
                <textarea
                  className="textarea textarea-bordered block w-full"
                  rows={3}
                  required
                  maxLength={2000}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={active.action === 'approve' ? !confirmed : !reason.trim()}
              >
                {t(active.action === 'approve' ? 'confirmApproval' : 'sendReport')}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setSelected(undefined);
                  setConfirmed(false);
                }}
              >
                {t('cancel')}
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {busy && <p role="status">{t('sending')}</p>}
    </div>
  );
}
