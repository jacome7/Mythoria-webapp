'use client';

import { DIRECT_PRICES } from '@/lib/direct-payments/catalog';
import { useLocale, useTranslations } from 'next-intl';
import { formatEuros, type DirectQuote } from './checkout-client';

export function DirectPrice({ quote, totalLabel }: { quote: DirectQuote; totalLabel?: string }) {
  const t = useTranslations('DirectPayments');
  const locale = useLocale();
  const settled = quote.status === 'consumed' || quote.status === 'ready';
  const euros = (cents: number) => formatEuros(cents, locale);

  return (
    <div className="space-y-2 rounded-xl border border-base-300 bg-base-100 p-4 text-sm">
      {quote.isFree && <p className="text-success">{t('firstBook')}</p>}
      <dl className="space-y-2">
        <div className="flex justify-between gap-4">
          <dt>{totalLabel ?? t('price')}</dt>
          <dd className="whitespace-nowrap font-medium">
            {euros(quote.isFree ? DIRECT_PRICES.ebook : quote.priceCents)}
          </dd>
        </div>
        {quote.isFree && (
          <div className="flex justify-between gap-4 text-success">
            <dt>{t('welcomeGift')}</dt>
            <dd className="whitespace-nowrap">−{euros(DIRECT_PRICES.ebook)}</dd>
          </div>
        )}
        <div className="flex justify-between gap-4">
          <dt>{t('balanceApplied')}</dt>
          <dd className="whitespace-nowrap">
            {quote.walletCents > 0 ? '−' : ''}
            {euros(quote.walletCents)}
          </dd>
        </div>
        {settled && quote.stripeCents > 0 && (
          <div className="flex justify-between gap-4">
            <dt>{t('paymentReceived')}</dt>
            <dd className="whitespace-nowrap">−{euros(quote.stripeCents)}</dd>
          </div>
        )}
        <div className="flex justify-between gap-4 border-t border-base-300 pt-2 font-semibold">
          <dt>{t('dueToday')}</dt>
          <dd className="whitespace-nowrap">{euros(settled ? 0 : quote.stripeCents)}</dd>
        </div>
        {Number.isSafeInteger(quote.balanceCents) && (
          <div className="flex justify-between gap-4 text-base-content/75">
            <dt>{t('remainingBalance')}</dt>
            <dd className="whitespace-nowrap">
              {euros(quote.id ? quote.balanceCents : quote.balanceCents - quote.walletCents)}
            </dd>
          </div>
        )}
      </dl>
      {quote.priceCents > 0 && <p className="text-xs">{t('taxIncluded')}</p>}
      {quote.stripeCents > 0 && !settled && <p className="text-xs">{t('billingNotice')}</p>}
    </div>
  );
}

export function CheckoutPrice({
  quote,
  error,
  retryQuote,
  totalLabel,
}: {
  quote?: DirectQuote;
  error?: string;
  retryQuote: () => void;
  totalLabel?: string;
}) {
  const t = useTranslations('DirectPayments');
  return (
    <div className="space-y-2">
      {quote ? (
        <DirectPrice quote={quote} totalLabel={totalLabel} />
      ) : (
        !error && <p role="status">{t('loadingPrice')}</p>
      )}
      {error && (
        <div className="space-y-2">
          <p role="alert">{error}</p>
          {!quote && (
            <button type="button" className="btn btn-outline btn-sm" onClick={retryQuote}>
              {t('retry')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
