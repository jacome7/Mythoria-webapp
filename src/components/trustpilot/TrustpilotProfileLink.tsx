'use client';

import { ExternalLink, Star } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { trackTrustpilot } from '@/lib/trustpilot/analytics';
import { trustpilotProfileUrl, trustpilotReviewUrl } from '@/lib/trustpilot/urls';

function TrustpilotWordmark() {
  return (
    <span className="inline-flex items-center gap-1.5 text-[1.05rem] font-bold leading-none text-[#191919]">
      <svg viewBox="0 0 24 24" className="size-5 text-[#00b67a]" aria-hidden="true">
        <path
          fill="currentColor"
          d="M12 1.7 14.9 8l6.8.6-5.2 4.5 1.6 6.6L12 16.2 5.9 19.7 7.5 13.1 2.3 8.6 9.1 8 12 1.7Z"
        />
      </svg>
      Trustpilot
    </span>
  );
}

export default function TrustpilotProfileLink({
  placement,
  writeReview = false,
  appearance = 'default',
  className,
  children,
}: {
  placement: 'hero' | 'pricing' | 'community' | 'footer';
  writeReview?: boolean;
  appearance?: 'default' | 'button' | 'logo';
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
      {appearance === 'logo' ? (
        <TrustpilotWordmark />
      ) : appearance === 'button' ? (
        <>
          <Star aria-hidden="true" className="size-[1.05rem] shrink-0 fill-current" />
          {children}
        </>
      ) : writeReview && children.endsWith(brand) ? (
        <>
          {children.slice(0, -brand.length)}
          <strong className="block text-3xl font-extrabold">{brand}</strong>
        </>
      ) : (
        children
      )}
      {appearance === 'default' && !writeReview && placement !== 'footer' && (
        <ExternalLink
          aria-hidden="true"
          className="ml-1 inline-block size-[0.8em] align-[-0.06em]"
        />
      )}
    </a>
  );
}
