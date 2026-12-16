'use client';

import { ExternalLink } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { trackTrustpilot } from '@/lib/trustpilot/analytics';
import { trustpilotProfileUrl, trustpilotReviewUrl } from '@/lib/trustpilot/urls';

export default function TrustpilotProfileLink({
  placement,
  writeReview = false,
  className,
  children,
}: {
  placement: 'hero' | 'pricing' | 'community' | 'footer';
  writeReview?: boolean;
  className?: string;
  children: string;
}) {
  const locale = useLocale();
  const t = useTranslations('Trustpilot');
  const brand = 'Trustpilot';

  const trackClick = () =>
    trackTrustpilot(
      writeReview ? 'trustpilot_review_click' : 'trustpilot_profile_click',
      placement,
      locale,
    );

  return (
    <a
      href={writeReview ? trustpilotReviewUrl(locale) : trustpilotProfileUrl(locale)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${children} (${t('opensNewTab')})`}
      className={className}
      onClick={trackClick}
      onAuxClick={(event) => {
        if (event.button === 1) trackClick();
      }}
    >
      {writeReview && children.endsWith(brand) ? (
        <>
          {children.slice(0, -brand.length)}
          <strong className="block text-3xl font-extrabold">{brand}</strong>
        </>
      ) : (
        children
      )}
      {!writeReview && placement !== 'footer' && (
        <ExternalLink
          aria-hidden="true"
          className="ml-1 inline-block size-[0.8em] align-[-0.06em]"
        />
      )}
    </a>
  );
}
