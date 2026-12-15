'use client';
import { Ticket } from 'lucide-react';
import React, { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { conversions } from '@/lib/openai-ads/events';
import { trackOpenAiAdsEvent } from '@/lib/openai-ads/pixel';
import { formatEuros } from './direct-payments/checkout-client';

interface Props {
  onRedeemed?: (amountCents: number, balanceCents: number) => void;
  compact?: boolean;
}

export const PromotionCodeRedeemer: React.FC<Props> = ({ onRedeemed, compact }) => {
  const tVoucher = useTranslations('Voucher');
  const tDirect = useTranslations('DirectPayments');
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [message, setMessage] = useState<string>('');

  const handleCodeChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setCode(event.target.value);
  };

  async function apply() {
    if (!code.trim()) return;
    setStatus('loading');
    setMessage(tVoucher('checking'));
    try {
      const res = await fetch('/api/codes/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (
        !res.ok ||
        !Number.isSafeInteger(data.amountCents) ||
        !Number.isSafeInteger(data.balanceCents)
      ) {
        setStatus('error');
        setMessage(tVoucher(res.status === 400 ? 'invalid' : 'unavailable'));
        return;
      }
      setStatus('success');
      // Always localize success client-side to respect current locale.
      setMessage(tDirect('promoApplied', { amount: formatEuros(data.amountCents, locale) }));
      if (typeof data.adEventId === 'string' && data.adEventId) {
        trackOpenAiAdsEvent({ ...conversions.promoCodeRedeemed(''), eventId: data.adEventId });
      }
      onRedeemed?.(data.amountCents, data.balanceCents);
    } catch {
      setStatus('error');
      setMessage(tVoucher('unavailable'));
    }
  }

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="link link-primary flex items-center gap-2"
      >
        <Ticket /> {tVoucher('haveCode')}
      </button>
    );
  }

  return (
    <div className={`mt-2 ${compact ? '' : 'p-3 rounded-md bg-base-200'}`}>
      <div className="flex gap-2 items-center">
        <input
          type="text"
          value={code}
          onChange={handleCodeChange}
          aria-label={tVoucher('sectionHeading')}
          placeholder={tVoucher('placeholder')}
          className="input input-bordered input-sm min-w-0 flex-1"
          disabled={status === 'loading' || status === 'success'}
        />
        <button
          type="button"
          onClick={apply}
          className="btn btn-primary btn-sm"
          disabled={status === 'loading' || status === 'success'}
        >
          {tVoucher('apply')}
        </button>
      </div>
      {status !== 'idle' && (
        <div
          className={`mt-2 text-sm ${
            status === 'success' ? 'text-primary' : status === 'error' ? 'text-error' : 'opacity-80'
          }`}
          aria-live="polite"
        >
          {message}
        </div>
      )}
    </div>
  );
};

export default PromotionCodeRedeemer;
