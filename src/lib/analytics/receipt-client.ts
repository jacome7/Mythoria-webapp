import { getStoredConsent } from '@/lib/consent';
import { analyticsPrivacyPaused } from './destinations';

let queue: Promise<void> = Promise.resolve();
let epoch = 0;
let readyUntil = 0;
let receiptGrant: number | undefined;
let revocationRequired = false;
let ensuring: { epoch: number; promise: Promise<boolean> } | undefined;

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

async function revoke(): Promise<boolean> {
  try {
    const response = await fetch('/api/analytics/attribution/revoke', {
      method: 'POST',
      keepalive: true,
    });
    if (!response.ok) {
      revocationRequired = true;
      return false;
    }
    revocationRequired = false;
    return true;
  } catch {
    revocationRequired = true;
    return false;
  }
}

export function clearAnalyticsAttributionReceipt(): void {
  epoch += 1;
  readyUntil = 0;
}

/** Queue withdrawal behind any in-flight capture and before any subsequent grant. */
export function revokeAnalyticsAttributionReceipt(): Promise<boolean> {
  clearAnalyticsAttributionReceipt();
  revocationRequired = true;
  return serialize(revoke);
}

export function ensureAnalyticsAttributionReceipt(): Promise<boolean> {
  if (!canCaptureReceipt()) return Promise.resolve(false);
  if (readyUntil > Date.now() && !revocationRequired) return Promise.resolve(true);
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
  return serialize(async () => {
    if (!canCaptureReceipt() || requestEpoch !== epoch) return false;
    // Fail closed after a failed withdrawal; retry before creating another receipt.
    if (revocationRequired && !(await revoke())) return false;
    if (!canCaptureReceipt() || requestEpoch !== epoch) return false;
    try {
      const response = await fetch('/api/analytics/attribution', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
      });
      const result = (await response.json()) as { captured?: boolean };
      if (!canCaptureReceipt() || requestEpoch !== epoch) return false;
      if (!response.ok || !result.captured) return false;
      readyUntil = Date.now() + 60_000;
      return true;
    } catch {
      return false;
    }
  });
}
