'use client';

import { ExternalLink } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { trackTrustpilot } from '@/lib/trustpilot/analytics';
import { trustpilotProfileUrl } from '@/lib/trustpilot/urls';

export default function TrustpilotProfileLink({
  placement,
  className,
  children,
}: {
  placement: 'hero' | 'pricing' | 'community' | 'footer';
  className?: string;
  children: string;
}) {
  const locale = useLocale();
  const t = useTranslations('Trustpilot');

  return (
    <a
      href={trustpilotProfileUrl(locale)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${children} (${t('opensNewTab')})`}
      className={className}
      onClick={() => trackTrustpilot('trustpilot_profile_click', placement, locale)}
      onAuxClick={(event) => {
        if (event.button === 1) trackTrustpilot('trustpilot_profile_click', placement, locale);
      }}
    >
      {children}
      {placement !== 'footer' && (
        <ExternalLink
          aria-hidden="true"
          className="ml-1 inline-block size-[0.8em] align-[-0.06em]"
        />
      )}
    </a>
  );
}
