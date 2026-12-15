'use client';
import { Suspense, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ANALYTICS_URL_CLEANED_EVENT } from '@/lib/analytics/destinations';

export default function PreviousCheckout() {
  const t = useTranslations('DirectPayments');
  return (
    <Suspense fallback={<p role="status">{t('confirming')}</p>}>
      <PaymentStatus />
    </Suspense>
  );
}
function PaymentStatus() {
  const locale = useLocale(),
    t = useTranslations('DirectPayments'),
    search = useSearchParams();
  const session = search?.get('payment') === 'stripe_success' ? search.get('session_id') : null;
  const [status, setStatus] = useState<
    | 'confirming'
    | 'paymentPending'
    | 'paymentReceived'
    | 'failed'
    | 'paymentExpired'
    | 'paymentCancelled'
    | 'sessionMissing'
  >('confirming');
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    async function poll() {
      try {
        const response = await fetch(
          '/api/payments/stripe/session?sessionId=' + encodeURIComponent(session!),
          { cache: 'no-store', signal: controller.signal },
        );
        if (!response.ok) {
          setStatus('sessionMissing');
          return;
        }
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (data.status === 'completed') {
          setStatus('paymentReceived');
          const url = new URL(window.location.href);
          url.searchParams.delete('session_id');
          url.searchParams.delete('payment');
          window.history.replaceState(window.history.state, '', url);
          window.dispatchEvent(new Event(ANALYTICS_URL_CLEANED_EVENT));
          window.location.replace('/' + locale + '/credits-and-payments');
        } else if (data.status === 'failed') setStatus('failed');
        else if (data.status === 'expired') setStatus('paymentExpired');
        else if (data.status === 'cancelled') setStatus('paymentCancelled');
        else if (++attempts < 12) timer = setTimeout(poll, 1500);
        else setStatus('paymentPending');
      } catch {
        if (!controller.signal.aborted) setStatus('sessionMissing');
      }
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [session, locale]);
  return (
    <main className="mx-auto my-12 max-w-xl space-y-4 rounded-2xl border border-base-300 p-6">
      <h1 className="text-2xl font-bold">{t(session ? 'paymentHistory' : 'pricing.title')}</h1>
      <p role="status">{t(session ? status : 'pricing.subtitle')}</p>
      <Link
        className="btn btn-primary"
        href={'/' + locale + (session ? '/credits-and-payments' : '/pricing')}
      >
        {t(session ? 'paymentHistory' : 'viewPrices')}
      </Link>
    </main>
  );
}
