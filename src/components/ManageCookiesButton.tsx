'use client';

import { Cookie } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { CONSENT_PREFERENCES_REQUESTED_EVENT } from '@/lib/consent';

export default function ManageCookiesButton({ className }: { className?: string }) {
  const t = useTranslations('CookieConsent');

  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(CONSENT_PREFERENCES_REQUESTED_EVENT))}
      className={className ?? 'btn btn-outline btn-primary gap-2'}
      aria-haspopup="dialog"
    >
      {!className && <Cookie className="h-4 w-4" aria-hidden="true" />}
      {t('manageCookies')}
    </button>
  );
}
