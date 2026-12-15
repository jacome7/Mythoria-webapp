'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Link } from '@/i18n/routing';
import { PromotionCodeRedeemer } from '@/components/PromotionCodeRedeemer';
import { directBalance, formatEuros, type DirectBalance } from './checkout-client';

export function AccountBalance({
  compact = false,
  className = '',
}: {
  compact?: boolean;
  className?: string;
}) {
  const locale = useLocale();
  const t = useTranslations('DirectPayments');
  const [balance, setBalance] = useState<DirectBalance>();
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void directBalance(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          setBalance(next);
          setError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [revision]);

  const balanceLabel = balance
    ? t('balanceLabel', { amount: formatEuros(balance.balanceCents, locale) })
    : t('balance');

  if (compact)
    return (
      <Link href="/profile" className={`btn btn-outline ${className}`}>
        {balanceLabel}
      </Link>
    );

  return (
    <div className="space-y-3 rounded-xl bg-base-200 p-4 text-start">
      <h3 className="font-semibold">{balanceLabel}</h3>
      <p className="text-sm">{t('balanceDescription')}</p>
      {balance && (
        <ul className="space-y-1 text-sm">
          {balance.freeEbooks > 0 && <li>{t('freeBookAvailable')}</li>}
          <li>
            {t('imageBalance', { free: balance.freeImageEdits, paid: balance.purchasedImageEdits })}
          </li>
          <li>
            {t('textBalance', { free: balance.freeTextEdits, paid: balance.purchasedTextEdits })}
          </li>
        </ul>
      )}
      {error && (
        <p role="alert" className="text-sm">
          {t('quoteError')}
        </p>
      )}
      <PromotionCodeRedeemer
        compact
        onRedeemed={(_amount, balanceCents) => {
          setBalance((current) => (current ? { ...current, balanceCents } : current));
          setError(false);
          setRevision((value) => value + 1);
        }}
      />
      <Link href="/credits-and-payments" className="link link-primary text-sm">
        {t('paymentHistory')}
      </Link>
    </div>
  );
}
