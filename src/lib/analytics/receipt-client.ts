import { getStoredConsent } from '@/lib/consent';
import { analyticsPrivacyPaused } from './destinations';

// An aborted request may still commit. Keep a random retry key across reloads
// until the HttpOnly receipt has been acknowledged, never across grants.
const retryName = 'mythoria:receipt-retry';
let retry: { grant: number; until: number; key: string } | undefined;
function retryKey(grant: number): string {
  if (retry?.grant === grant && retry.until > Date.now()) return retry.key;
  try {
    const saved = JSON.parse(window.localStorage.getItem(retryName) || 'null');
    if (saved?.grant === grant && saved.until > Date.now() && typeof saved.key === 'string') {
      retry = saved;
      return saved.key;
    }
  } catch {
    /* Storage is optional. */
  }
  retry = { grant, until: Date.now() + 120_000, key: crypto.randomUUID() };
  try {
    window.localStorage.setItem(retryName, JSON.stringify(retry));
  } catch {
    /* Memory only. */
  }
  return retry.key;
}

function forgetRetry() {
  try {
    if (JSON.parse(window.localStorage.getItem(retryName) || 'null')?.key === retry?.key)
      window.localStorage.removeItem(retryName);
  } catch {
    /* Memory only. */
  }
  retry = undefined;
}

const pendingCaptures = new Map<string, Promise<boolean>>();
let queue: Promise<void> = Promise.resolve();
let epoch = 0;
let readyUntil = 0;
let receiptGrant: number | undefined;
type Withdrawal = { scope: 'analytics' | 'advertising'; through: number };
const scopes = ['analytics', 'advertising'] as const;
const withdrawalPrefix = 'mythoria:pending-withdrawal:';
const memoryWithdrawals: Partial<Record<Withdrawal['scope'], number>> = {};
export const ANALYTICS_WITHDRAWAL_CHANGED_EVENT = 'mythoria:withdrawal-changed';
let ensuring: { epoch: number; promise: Promise<boolean> } | undefined;

export function isAnalyticsWithdrawalStorageKey(key: string | null): boolean {
  return key === null || scopes.some((scope) => key === withdrawalPrefix + scope);
}

function pendingThrough(scope: Withdrawal['scope']): number {
  try {
    const stored = Number(window.localStorage.getItem(withdrawalPrefix + scope));
    if (Number.isSafeInteger(stored) && stored > 0) {
      return Math.max(stored, memoryWithdrawals[scope] ?? 0);
    }
  } catch {
    // The same-tab queue also works when storage is disabled.
  }
  return memoryWithdrawals[scope] ?? 0;
}

export function hasPendingAnalyticsWithdrawal(scope?: Withdrawal['scope']): boolean {
  return scope ? pendingThrough(scope) > 0 : scopes.some((value) => pendingThrough(value) > 0);
}

function rememberWithdrawal(scope: Withdrawal['scope'], through: number): void {
  const cutoff = Math.max(through, pendingThrough(scope));
  try {
    window.localStorage.setItem(withdrawalPrefix + scope, String(cutoff));
    delete memoryWithdrawals[scope];
  } catch {
    memoryWithdrawals[scope] = cutoff;
  }
}

function acknowledge({ scope, through }: Withdrawal): void {
  if (memoryWithdrawals[scope] === through) delete memoryWithdrawals[scope];
  try {
    const key = withdrawalPrefix + scope;
    if (window.localStorage.getItem(key) === String(through)) window.localStorage.removeItem(key);
  } catch {
    // Keep an unreadable stored cutoff until storage is accessible again.
  }
  window.dispatchEvent(new Event(ANALYTICS_WITHDRAWAL_CHANGED_EVENT));
}

function canCaptureReceipt() {
  const consent = getStoredConsent();
  const grant = consent?.state.analytics_storage === 'granted' ? consent.timestamp : undefined;
  if (receiptGrant !== grant) {
    clearAnalyticsAttributionReceipt();
    receiptGrant = grant;
  }
  return !analyticsPrivacyPaused() && grant !== undefined;
}

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = queue.then(operation);
  queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function revokePending(): Promise<boolean> {
  const withdrawal = scopes
    .map((scope) => ({ scope, through: pendingThrough(scope) }))
    .filter(({ through }) => through > 0)
    .sort((a, b) => a.through - b.through)[0];
  if (!withdrawal) return true;
  try {
    const response = await fetch('/api/analytics/attribution/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(withdrawal),
      keepalive: true,
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return false;
    acknowledge(withdrawal);
    if (pendingThrough(withdrawal.scope) === withdrawal.through) return false;
    return hasPendingAnalyticsWithdrawal() ? revokePending() : true;
  } catch {
    return false;
  }
}

export function clearAnalyticsAttributionReceipt(): void {
  epoch += 1;
  forgetRetry();
  readyUntil = 0;
}

/** Queue withdrawal behind any in-flight capture and before any subsequent grant. */
export function revokeAnalyticsAttributionReceipt(
  scope: Withdrawal['scope'] = 'analytics',
  through = Date.now(),
): Promise<boolean> {
  clearAnalyticsAttributionReceipt();
  rememberWithdrawal(scope, through);
  return serialize(revokePending);
}

export function retryAnalyticsWithdrawal(): void {
  if (hasPendingAnalyticsWithdrawal()) void serialize(revokePending);
}

export function ensureAnalyticsAttributionReceipt(): Promise<boolean> {
  if (!canCaptureReceipt()) return Promise.resolve(false);
  if (readyUntil > Date.now() && !hasPendingAnalyticsWithdrawal()) return Promise.resolve(true);
  if (ensuring?.epoch === epoch) return ensuring.promise;
  const request = captureAnalyticsAttribution({});
  const current = { epoch, promise: request };
  ensuring = current;
  void request.finally(() => {
    if (ensuring === current) ensuring = undefined;
  });
  return request;
}

export function captureAnalyticsAttribution(payload: Record<string, unknown>): Promise<boolean> {
  if (!canCaptureReceipt()) return Promise.resolve(false);
  const requestEpoch = epoch;
  const body = JSON.stringify(payload);
  const signature = requestEpoch + ':' + body;
  const pending = pendingCaptures.get(signature);
  if (pending) return pending;
  const operation = serialize(async () => {
    if (!canCaptureReceipt() || requestEpoch !== epoch) return false;
    // Fail closed after a failed withdrawal; retry before creating another receipt.
    if (hasPendingAnalyticsWithdrawal() && !(await revokePending())) return false;
    if (!canCaptureReceipt() || requestEpoch !== epoch) return false;
    try {
      const key = retryKey(receiptGrant!);
      const send = () =>
        fetch('/api/analytics/attribution', {
          method: 'POST',
          referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/json', 'X-Receipt-Retry': key },
          body,
          keepalive: true,
          signal: AbortSignal.timeout(8000),
        });
      let response = await send();
      let result = (await response.json()) as { captured?: boolean; retryAfterMs?: number };
      const delay = result.retryAfterMs;
      if (response.status === 202 && delay && delay > 0 && delay <= 1525) {
        await new Promise((resolve) => window.setTimeout(resolve, delay));
        if (!canCaptureReceipt() || requestEpoch !== epoch || hasPendingAnalyticsWithdrawal())
          return false;
        response = await send();
        result = await response.json();
      }
      if (!canCaptureReceipt() || requestEpoch !== epoch) return false;
      if (!response.ok || !result.captured) {
        console.info('[Analytics] receipt unavailable', {
          reason: response.status === 202 ? 'receipt_rejected' : 'receipt_failed',
        });
        return false;
      }
      forgetRetry();
      readyUntil = Date.now() + 60_000;
      return true;
    } catch (error) {
      console.info('[Analytics] receipt unavailable', {
        reason:
          error instanceof Error && error.name === 'TimeoutError'
            ? 'receipt_timeout'
            : 'receipt_failed',
      });
      return false;
    }
  });
  pendingCaptures.set(signature, operation);
  void operation.then(
    () => pendingCaptures.delete(signature),
    () => pendingCaptures.delete(signature),
  );
  return operation;
}
