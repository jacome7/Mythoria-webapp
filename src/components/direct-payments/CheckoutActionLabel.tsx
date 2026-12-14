'use client';
import { useLocale, useTranslations } from 'next-intl';
import { checkoutButtonLabel, formatEuros, type DirectQuote } from './checkout-client';

export function CheckoutActionLabel({
  quote,
  fallback,
  generate = false,
}: {
  quote?: DirectQuote;
  fallback: React.ReactNode;
  generate?: boolean;
}) {
  const t = useTranslations('DirectPayments');
  const tRecovery = useTranslations('Recovery');
  const locale = useLocale();
  const key = checkoutButtonLabel(quote, generate ? 'payAndGenerate' : 'payAndContinue');
  if (!quote) return fallback;
  if (quote.dispatchPending) return tRecovery('retryPurchase');
  if (quote.status === 'consumed') return t('viewPurchase');
  if (key === 'resumeOrder') return t(key);
  if (key)
    return t(key === 'resume' ? 'resumeAmount' : key, {
      amount: formatEuros(quote.stripeCents, locale),
    });
  if (quote.isFree && generate) return t('createFree');
  if (quote.walletCents > 0)
    return t('useBalance', { amount: formatEuros(quote.walletCents, locale) });
  return fallback;
}
