'use client';

import type { ComponentProps } from 'react';
import { useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { getGoogleAnalyticsContext, trackAuth } from '@/lib/analytics';
import { captureAnalyticsAttribution } from '@/lib/analytics/receipt-client';
import { getSignupHandoffParam, SIGNUP_HANDOFF_PARAM } from '@/lib/auth-return';
import { getStoredConsent } from '@/lib/consent';

type Props = Omit<ComponentProps<typeof Link>, 'href' | 'onNavigate'> & { href: string };

export default function RegistrationLink({ href, ...props }: Props) {
  const router = useRouter();
  const navigating = useRef(false);

  return (
    <Link
      {...props}
      href={href}
      onNavigate={(event) => {
        const grant = getStoredConsent();
        if (grant?.state.analytics_storage !== 'granted') return;
        event.preventDefault();
        if (navigating.current) return;
        navigating.current = true;
        trackAuth.signUpStarted();

        const requestBudget = AbortSignal.timeout(600);
        const visit = async () => {
          const context = await getGoogleAnalyticsContext({ timeoutMs: 200 });
          if (context?.sessionId && getStoredConsent()?.timestamp === grant.timestamp) {
            await captureAnalyticsAttribution({ analyticsContext: context });
          }
          if (requestBudget.aborted || getStoredConsent()?.timestamp !== grant.timestamp) return;
          const response = await fetch('/api/analytics/attribution/signup', {
            method: 'POST',
            signal: requestBudget,
          });
          if (!response.ok) return;
          const result = (await response.json()) as { reference?: string };
          return getSignupHandoffParam(result.reference);
        };
        let latestTimer: number;
        const timeout = new Promise<undefined>((resolve) => {
          latestTimer = window.setTimeout(resolve, 750);
        });
        void Promise.race([visit().catch(() => undefined), timeout]).then((reference) => {
          window.clearTimeout(latestTimer);
          navigating.current = false;
          const destination = new URL(href, window.location.origin);
          if (reference) destination.searchParams.set(SIGNUP_HANDOFF_PARAM, reference);
          router.push(destination.pathname + destination.search + destination.hash);
        });
      }}
    />
  );
}
