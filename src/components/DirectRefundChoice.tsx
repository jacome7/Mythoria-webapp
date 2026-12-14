'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
export default function DirectRefundChoice({
  id,
  restoredAt,
  expectedCents,
}: {
  id: string;
  restoredAt: string;
  expectedCents: number;
}) {
  const t = useTranslations('EuroPayments');
  const router = useRouter();
  const [checked, check] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  if (submitted) return <p role="status">{t('sent')}</p>;
  return (
    <div className="mt-4 flex flex-col gap-3 text-sm">
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={pending || checked}
        onClick={async () => {
          setPending(true);
          setError(false);
          try {
            const res = await fetch('/api/direct-payments/orders/' + id + '/cancel', {
              method: 'POST',
            });
            if (!res.ok) throw Error();
            setSubmitted(true);
            router.refresh();
          } catch {
            setError(true);
            setPending(false);
          }
        }}
      >
        {t('original')}
      </button>
      <label className="flex items-start gap-2">
        <input
          className="checkbox checkbox-sm"
          type="checkbox"
          checked={checked}
          onChange={(e) => check(e.target.checked)}
        />
        {t('consent')}
      </label>
      <button
        className="btn btn-outline btn-sm"
        disabled={!checked || pending}
        onClick={async () => {
          setPending(true);
          setError(false);
          try {
            const res = await fetch('/api/direct-payments/orders/' + id + '/restore-balance', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ consent: true, restoredAt, expectedCents }),
            });
            if (!res.ok) throw Error();
            setSubmitted(true);
            router.refresh();
          } catch {
            setError(true);
            setPending(false);
          }
        }}
      >
        {t('restore')}
      </button>
      {error && <p role="alert">{t('error')}</p>}
    </div>
  );
}
