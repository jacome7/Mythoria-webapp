'use client';

import { getGoogleAnalyticsContext } from '@/lib/analytics';
import { getSignupHandoffParam } from '@/lib/auth-return';
import { canMeasureGaPage } from './page-context';
import { getStoredConsent } from '@/lib/consent';
import { captureAnalyticsAttribution, hasPendingAnalyticsWithdrawal } from './receipt-client';

export async function beginAuthEntry(action: 'prepare' | 'signup', authReference?: string) {
  const consent = getStoredConsent();
  if (consent?.state.analytics_storage !== 'granted') return;
  const active = () =>
    getStoredConsent()?.timestamp === consent.timestamp &&
    !hasPendingAnalyticsWithdrawal('analytics');
  const budget = new AbortController();

  const visit = async () => {
    let analyticsContext: { clientId: string; sessionId: number } | undefined;
    const useExistingReceipt =
      !authReference && !canMeasureGaPage(new URL(window.location.href), document.referrer);
    if (!authReference && !useExistingReceipt) {
      const context = await getGoogleAnalyticsContext({ timeoutMs: 200 });
      if (!context?.sessionId || !active()) return;
      if (!(await captureAnalyticsAttribution({ analyticsContext: context }))) return;
      analyticsContext = { clientId: context.clientId, sessionId: context.sessionId };
    }
    if (budget.signal.aborted || !active()) return;
    const response = await fetch('/api/analytics/attribution/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, authReference, analyticsContext, useExistingReceipt }),
      signal: budget.signal,
    });
    if (!response.ok || !active()) return;
    const result = (await response.json()) as { reference?: string };
    if (active()) return getSignupHandoffParam(result.reference);
  };

  let latestTimer = 0;
  const timeout = new Promise<undefined>((resolve) => {
    latestTimer = window.setTimeout(() => {
      budget.abort();
      resolve(undefined);
    }, 750);
  });
  try {
    return await Promise.race([visit().catch(() => undefined), timeout]);
  } finally {
    window.clearTimeout(latestTimer);
  }
}

export function startRegistration(reference: string) {
  return beginAuthEntry('signup', reference);
}
