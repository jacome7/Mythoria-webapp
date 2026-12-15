'use client';

import { getGoogleAnalyticsContext } from '@/lib/analytics';
import { getSignupHandoffParam } from '@/lib/auth-return';
import { canMeasureGaPage } from './page-context';
import { getStoredConsent } from '@/lib/consent';
import { captureAnalyticsAttribution, hasPendingAnalyticsWithdrawal } from './receipt-client';
import { analyticsPrivacyPaused } from './destinations';

type Pair = { clientId: string; sessionId: number };
type Action = 'prepare' | 'signup';
type Entry = {
  action: Action;
  authReference?: string;
  analyticsContext?: Pair;
  useExistingReceipt?: boolean;
};
let prepared:
  { grant: number; pair: Pair; until: number; result: Promise<string | undefined> } | undefined;

function active(grant: number) {
  const consent = getStoredConsent();
  return (
    consent?.timestamp === grant &&
    consent.state.analytics_storage === 'granted' &&
    !analyticsPrivacyPaused() &&
    !hasPendingAnalyticsWithdrawal('analytics')
  );
}

async function send(entry: Entry, grant: number) {
  const body = JSON.stringify({ ...entry, retryKey: crypto.randomUUID() });
  for (const delay of [0, 250]) {
    if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay));
    if (!active(grant)) return;
    try {
      const response = await fetch('/api/analytics/attribution/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
        signal: AbortSignal.timeout(2500),
      });
      if (response.status >= 500) continue;
      const result = (await response.json()) as { reference?: string; reason?: string };
      if (!active(grant)) return;
      if (response.status === 200) return getSignupHandoffParam(result.reference);
      if (
        !['receipt_unavailable', 'missing_session', 'signup_handoff_unavailable'].includes(
          result.reason ?? '',
        )
      )
        return;
    } catch {
      console.info('[Analytics] signup', { reason: 'handoff_retry' });
    }
  }
}

export function clearPreparedAuthEntry() {
  prepared = undefined;
}

// Share a neutral preparation with a click while its response is in flight.
// A different grant or GA pair must always start a new preparation.
function matchesPrepared(grant: number, pair: Pair) {
  return (
    prepared?.grant === grant &&
    prepared.until > Date.now() &&
    prepared.pair.clientId === pair.clientId &&
    prepared.pair.sessionId === pair.sessionId
  );
}

export function prepareAuthEntry(grant: number, pair: Pair) {
  if (!active(grant)) return;
  if (prepared && matchesPrepared(grant, pair)) return prepared.result;
  const result = send({ action: 'prepare', analyticsContext: pair }, grant).catch(() => undefined);
  prepared = { grant, pair, until: Date.now() + 5 * 60_000, result };
  void result.then((reference) => {
    if (!reference && prepared?.result === result) clearPreparedAuthEntry();
  });
  return result;
}

export async function beginAuthEntry(action: Action, authReference?: string) {
  const grant = getStoredConsent()?.timestamp;
  if (!grant || !active(grant)) return;
  let expired = false;
  async function visit(timestamp: number) {
    if (authReference) return send({ action, authReference }, timestamp);
    if (!canMeasureGaPage(new URL(window.location.href), document.referrer)) {
      return send({ action, useExistingReceipt: true }, timestamp);
    }
    const context = await getGoogleAnalyticsContext({ timeoutMs: 1000, forceRefresh: true });
    if (expired || !active(timestamp)) return;
    if (!context?.sessionId) {
      console.info('[Analytics] signup', {
        reason: typeof window.gtag === 'function' ? 'session_unavailable' : 'ga_tag_not_ready',
      });
      return send({ action, useExistingReceipt: true }, timestamp);
    }
    const pair = { clientId: context.clientId, sessionId: context.sessionId };
    const warm = matchesPrepared(timestamp, pair);
    if (!warm && !(await captureAnalyticsAttribution({ analyticsContext: context }))) return;
    if (expired || !active(timestamp)) return;
    const reference = await prepareAuthEntry(timestamp, pair);
    if (!reference || expired || !active(timestamp)) return;
    return action === 'prepare' ? reference : send({ action, authReference: reference }, timestamp);
  }
  let timer = 0;
  const timeout = new Promise<string | undefined>((resolve) => {
    timer = window.setTimeout(() => {
      expired = true;
      console.info('[Analytics] signup', { reason: 'handoff_timeout' });
      // The HttpOnly preparation remains authoritative if activation is still in flight.
      resolve(active(grant) ? authReference : undefined);
    }, 1800);
  });
  try {
    return await Promise.race([visit(grant), timeout]);
  } catch {
    return undefined;
  } finally {
    window.clearTimeout(timer);
  }
}

export function startRegistration(reference?: string) {
  return beginAuthEntry('signup', reference);
}
