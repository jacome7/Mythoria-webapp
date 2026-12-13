const PRODUCTION_ORIGIN = 'https://mythoria.pt';
const PRODUCTION_MEASUREMENT_ID = 'G-86D0QFW197';
export const ANALYTICS_TAG_READY_EVENT = 'mythoria:analytics-tag-ready';
export const ANALYTICS_URL_CLEANED_EVENT = 'mythoria:analytics-url-cleaned';

export function analyticsPrivacyPaused(): boolean {
  return (
    process.env.ANALYTICS_PRIVACY_PAUSE === 'true' ||
    (typeof document !== 'undefined' && document.body?.dataset.analyticsPrivacyPaused === 'true')
  );
}

function configuredOrigin(value?: string): string | undefined {
  try {
    const url = new URL(value || '');
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      return undefined;
    }
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

/**
 * The audit host must use its own GA destination. This helper also gates the separate Ads pixel;
 * it must NEVER return a production identifier.
 */
export function getAuditBrowserMeasurementId(origin: string): string | undefined {
  if (analyticsPrivacyPaused()) return undefined;
  const auditOrigin = configuredOrigin(process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN);
  const measurementId = process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID;
  if (
    auditOrigin &&
    ![PRODUCTION_ORIGIN, 'https://www.mythoria.pt'].includes(auditOrigin) &&
    origin === auditOrigin &&
    measurementId !== PRODUCTION_MEASUREMENT_ID &&
    measurementId &&
    /^G-[A-Z0-9]+$/.test(measurementId)
  ) {
    return measurementId;
  }
  return undefined;
}

/** A new UTC lower bound is mandatory every time production delivery is resumed. */
export function getProductionAnalyticsStart(): Date | undefined {
  return activeUtcCutoff(process.env.ANALYTICS_PRODUCTION_START_AT);
}

export function activeUtcCutoff(raw?: string): Date | undefined {
  if (!raw || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw)) return;
  const start = new Date(raw);
  if (!Number.isFinite(start.getTime()) || start.getTime() > Date.now()) return;
  // Date.parse silently normalizes e.g. February 30 and 24:00.
  if (start.toISOString() !== (raw.includes('.') ? raw : raw.replace('Z', '.000Z'))) return;
  return start;
}

export function getServerAnalyticsDestination():
  { measurementId: string; apiSecret: string } | undefined {
  if (analyticsPrivacyPaused()) return undefined;
  const target = process.env.ANALYTICS_DELIVERY_TARGET;
  const origin = configuredOrigin(process.env.NEXT_PUBLIC_BASE_URL);
  if (target === 'production' && origin === PRODUCTION_ORIGIN && getProductionAnalyticsStart()) {
    const measurementId = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID?.trim();
    const apiSecret = process.env.GOOGLE_ANALYTICS_API_SECRET?.trim();
    if (measurementId === PRODUCTION_MEASUREMENT_ID && apiSecret)
      return { measurementId, apiSecret };
  }
  if (target === 'audit' && origin) {
    const measurementId = getAuditBrowserMeasurementId(origin);
    const apiSecret = process.env.ANALYTICS_AUDIT_API_SECRET?.trim();
    if (measurementId && apiSecret) return { measurementId, apiSecret };
  }
  return undefined;
}

/** Only this public ID may cross from the dynamic server layout to the client. */
export function getProductionBrowserId(): string | undefined {
  if (process.env.ANALYTICS_DELIVERY_TARGET !== 'production') return;
  return getServerAnalyticsDestination()?.measurementId;
}

/** Separate browsing origin is mandatory: never allow a same-origin frame with scripts. */
export function getAnalyticsFrameConfig() {
  const production = getProductionBrowserId();
  if (production)
    return { app: PRODUCTION_ORIGIN, frame: 'https://www.mythoria.pt', id: production };
  const app = configuredOrigin(process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN);
  const frame = configuredOrigin(process.env.ANALYTICS_AUDIT_FRAME_ORIGIN);
  if (
    !app ||
    !frame ||
    app === frame ||
    new URL(app).hostname !== 'localhost' ||
    new URL(frame).hostname !== 'localhost'
  )
    return;
  const id = getAuditBrowserMeasurementId(app);
  if (id) return { app, frame, id };
}

export function getBrowserMeasurementId(origin: string): string | undefined {
  if (analyticsPrivacyPaused()) return;
  if (
    origin === PRODUCTION_ORIGIN &&
    typeof document !== 'undefined' &&
    document.body?.dataset.ga4Stream === PRODUCTION_MEASUREMENT_ID &&
    process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID === PRODUCTION_MEASUREMENT_ID
  ) {
    return PRODUCTION_MEASUREMENT_ID;
  }
  return getAuditBrowserMeasurementId(origin);
}

export function isGaClientId(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,20}\.\d{1,20}$/.test(value);
}
