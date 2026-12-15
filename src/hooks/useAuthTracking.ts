'use client';

import { useUser } from '@clerk/nextjs';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { AUTH_ENTRY_PARAM, getSignupHandoffParam, SIGNUP_HANDOFF_PARAM } from '@/lib/auth-return';
import { ANALYTICS_URL_CLEANED_EVENT } from '@/lib/analytics/destinations';
import { hasPendingAnalyticsWithdrawal } from '@/lib/analytics/receipt-client';
import { getStoredConsent } from '@/lib/consent';

export function useAuthTracking() {
  const { isLoaded, isSignedIn } = useUser();
  const pathname = usePathname();

  useEffect(() => {
    if (!isLoaded || !isSignedIn || /\/(?:sign-in|sign-up)(?:\/|$)/.test(pathname)) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has(AUTH_ENTRY_PARAM)) return;
    const reference = getSignupHandoffParam(url.searchParams.get(AUTH_ENTRY_PARAM));
    const grant = getStoredConsent();
    let active = true;

    const finish = async () => {
      if (
        reference &&
        !url.searchParams.has(SIGNUP_HANDOFF_PARAM) &&
        grant?.state.analytics_storage === 'granted'
      ) {
        for (const delay of [0, 250, 500, 1000]) {
          if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay));
          if (
            !active ||
            getStoredConsent()?.timestamp !== grant.timestamp ||
            hasPendingAnalyticsWithdrawal('analytics')
          )
            break;
          try {
            const response = await fetch('/api/analytics/attribution/login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ reference }),
              keepalive: true,
              signal: AbortSignal.timeout(1500),
            });
            if (response.status !== 401 && response.status < 500) break;
          } catch {
            // A short retry covers Clerk hydration and transient response failures.
          }
        }
      }
      if (!active) return;
      const current = new URL(window.location.href);
      if (
        current.pathname !== url.pathname ||
        current.searchParams.get(AUTH_ENTRY_PARAM) !== url.searchParams.get(AUTH_ENTRY_PARAM)
      )
        return;
      current.searchParams.delete(AUTH_ENTRY_PARAM);
      window.history.replaceState(
        window.history.state,
        '',
        current.pathname + current.search + current.hash,
      );
      window.dispatchEvent(new Event(ANALYTICS_URL_CLEANED_EVENT));
    };

    void finish();
    return () => {
      active = false;
    };
  }, [isLoaded, isSignedIn, pathname]);
}
