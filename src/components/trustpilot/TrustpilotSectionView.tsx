'use client';

import { useLocale } from 'next-intl';
import { useEffect, useRef, type ReactNode } from 'react';
import { trackTrustpilot } from '@/lib/trustpilot/analytics';

export default function TrustpilotSectionView({
  children,
  className,
}: {
  children: ReactNode;
  className: string;
}) {
  const locale = useLocale();
  const section = useRef<HTMLElement>(null);
  const tracked = useRef(false);

  useEffect(() => {
    const target = section.current;
    if (!target || tracked.current || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (
          !target.isConnected ||
          !entry?.isIntersecting ||
          entry.intersectionRatio < 0.01 ||
          tracked.current
        ) {
          return;
        }

        tracked.current = true;
        observer.disconnect();
        trackTrustpilot('trustpilot_section_view', 'community', locale);
      },
      { threshold: 0.01 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [locale]);

  return (
    <section ref={section} className={className} aria-labelledby="trustpilot-community-title">
      {children}
    </section>
  );
}
