'use client';

import { getStoredConsent } from './consent';
import { takeAcquisition } from './analytics/acquisition';
import { startEngagementInterval, takeEngagement } from './analytics/engagement';
import type { ClientAnalyticsContext, GA4EcommerceItem } from './analytics/ecommerce';
import { readIntentContextFromDocumentCookie } from './campaign-context';
import { INTENT_CONTEXT_COOKIE } from '@/types/intent-context';
import { canMeasureGaPage, currentBrowserPageContext } from './analytics/page-context';
import {
  ANALYTICS_TAG_READY_EVENT,
  getBrowserMeasurementId,
  isGaClientId,
} from './analytics/destinations';
import {
  GA4_EVENT_NAMES,
  sanitizeAnalyticsEventParams,
  type GA4EventName,
} from './analytics/events';

export { GA4_EVENT_NAMES } from './analytics/events';
export type { GA4EventName } from './analytics/events';

declare global {
  interface Window {
    gtag: ((...args: unknown[]) => void) & { consentGrant?: number };
    dataLayer: unknown[];
  }
}

const isDebugModeEnabled = process.env.NEXT_PUBLIC_GA_DEBUG === 'true';

export type AnalyticsEvent = GA4EventName;

export interface AnalyticsEventParams {
  [key: string]:
    string | number | boolean | undefined | Record<string, unknown>[] | Record<string, unknown>;
}

export interface StoryEventParams extends AnalyticsEventParams {
  story_id?: string;
  story_genre?: string;
  total_chapters?: number;
  step?: number;
  step_number?: number;
  credits_spent?: number;
  run_id?: string;
  blocked_reason?: string;
}

export type PaidActionType = 'ebook' | 'audiobook' | 'print' | 'self_print' | 'ai_edit';
export type PaidActionStage = 'started' | 'completed' | 'failed';

export interface PaidActionEventParams extends AnalyticsEventParams {
  action_type: PaidActionType;
  action_stage?: PaidActionStage;
  credits_spent?: number;
  story_id?: string;
}

function browserDestination(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const consent = getStoredConsent();
  if (consent?.state.analytics_storage !== 'granted') return undefined;
  if (window.gtag?.consentGrant !== undefined && window.gtag.consentGrant !== consent.timestamp)
    return undefined;
  if (!canMeasureGaPage(new URL(window.location.href), document.referrer)) return undefined;
  return getBrowserMeasurementId(window.location.origin);
}

/** Queue a consent-aware GA4 event without injecting high-cardinality page context. */
export function trackEvent(
  eventName: AnalyticsEvent,
  parameters?: Record<string, unknown>,
): boolean {
  if (
    eventName === 'view_item' ||
    eventName === 'add_shipping_info' ||
    eventName === 'print_quote_view' ||
    eventName === 'checkout_error' ||
    eventName === 'begin_checkout' ||
    eventName === 'purchase' ||
    eventName === 'refund' ||
    eventName === 'login' ||
    eventName === 'sign_up_started' ||
    eventName === 'sign_up'
  )
    return false;
  const measurementId = browserDestination();
  if (!measurementId) return false;
  const globals = window as unknown as Record<string, unknown>;
  if (globals[`ga-disable-${measurementId}`] === true) return false;
  const gtag = window.gtag;
  if (!gtag || !document.getElementById('mythoria-audit-google-tag')) return false;

  try {
    const primaryIntent = readIntentContextFromDocumentCookie(
      document.cookie,
      INTENT_CONTEXT_COOKIE,
    )?.intent;
    const safeParameters = sanitizeAnalyticsEventParams(eventName, parameters || {});
    if (!safeParameters) {
      console.warn('[Analytics] Event rejected by runtime contract', { eventName });
      return false;
    }
    const eventParams = {
      ...(!eventName.startsWith('trustpilot_') &&
      primaryIntent &&
      parameters?.primary_intent === undefined
        ? { primary_intent: primaryIntent }
        : {}),
      ...safeParameters,
      ...(eventName === 'page_view'
        ? takeAcquisition(getStoredConsent()?.timestamp, window.location.pathname)
        : {}),
      page_location: eventName.startsWith('trustpilot_')
        ? window.location.origin
        : currentBrowserPageContext().pageLocation || window.location.origin,
      page_referrer: '',
      page_title: 'Mythoria',
      send_to: measurementId,
      ...(isDebugModeEnabled ? { debug_mode: true } : {}),
    };
    gtag('event', eventName, eventParams);
    startEngagementInterval();

    return true;
  } catch {
    return false;
  }
}

interface ItemListParams {
  item_list_id: string;
  item_list_name: string;
  items: GA4EcommerceItem[];
}

export const trackCommerce = {
  viewItemList: (params: ItemListParams) => trackEvent('view_item_list', { ...params }),
  selectItem: (params: ItemListParams) => trackEvent('select_item', { ...params }),
  addToCart: (params: { currency: string; value: number; items: GA4EcommerceItem[] }) =>
    trackEvent('add_to_cart', params),
  removeFromCart: (params: { currency: string; value: number; items: GA4EcommerceItem[] }) =>
    trackEvent('remove_from_cart', params),
};

const normalizedStepParams = (params: StoryEventParams): StoryEventParams => {
  const { step, ...rest } = params;
  return {
    ...rest,
    ...(params.step_number !== undefined
      ? { step_number: params.step_number }
      : step !== undefined
        ? { step_number: step }
        : {}),
  };
};

export const trackStoryCreation = {
  started: (params: StoryEventParams = {}) =>
    trackEvent('story_creation_started', normalizedStepParams(params)),
  stepCompleted: (params: StoryEventParams = {}) =>
    trackEvent('story_step_completed', normalizedStepParams(params)),
  stepViewed: (params: StoryEventParams = {}) =>
    trackEvent('story_step_viewed', normalizedStepParams(params)),
  generateClicked: (params: StoryEventParams = {}) =>
    trackEvent('story_generation_attempted', normalizedStepParams(params)),
  generationRequested: (params: StoryEventParams = {}) =>
    trackEvent('story_generation_requested', normalizedStepParams(params)),
};

export const trackPaidAction = (params: PaidActionEventParams): void => {
  trackEvent('paid_action', {
    action_type: params.action_type,
    action_stage: params.action_stage || 'started',
    credits_spent: params.credits_spent,
    story_id: params.story_id,
  });
};

const getGtagValue = (fieldName: 'client_id' | 'session_id', timeoutMs: number): Promise<unknown> =>
  new Promise((resolve) => {
    const measurementId = browserDestination();
    const gtag = window.gtag;
    if (!gtag || !measurementId) {
      resolve(undefined);
      return;
    }
    let settled = false;
    const finish = (value: unknown) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(undefined), timeoutMs);
    gtag('get', measurementId, fieldName, finish);
  });

const CONTEXT_CACHE_MS = 5 * 60 * 1000;
const RETRY_DELAYS_MS = [0, 100, 250, 500, 1_000, 2_000] as const;
let cachedAnalyticsContext: { value: ClientAnalyticsContext; expiresAt: number } | undefined;
let analyticsContextResolution:
  { deadline: number; promise: Promise<ClientAnalyticsContext | undefined> } | undefined;
let contextEpoch = 0;
let contextGrant: number | undefined;

export function clearGoogleAnalyticsContextCache(): void {
  contextEpoch++;
  cachedAnalyticsContext = undefined;
  analyticsContextResolution = undefined;
}

async function resolveGoogleAnalyticsContext(
  deadline: number,
  epoch: number,
  grant: number,
): Promise<ClientAnalyticsContext | undefined> {
  for (const delayMs of RETRY_DELAYS_MS) {
    if (delayMs > 0) {
      const remainingBeforeDelay = deadline - Date.now();
      if (remainingBeforeDelay <= 0) break;
      await new Promise((resolve) =>
        window.setTimeout(resolve, Math.min(delayMs, remainingBeforeDelay)),
      );
    }

    if (contextEpoch !== epoch || getStoredConsent()?.timestamp !== grant) return undefined;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const attemptBudget = Math.min(500, remaining);
    const [rawClientId, rawSessionId] = await Promise.all([
      getGtagValue('client_id', attemptBudget),
      getGtagValue('session_id', attemptBudget),
    ]);
    const clientId = typeof rawClientId === 'string' ? rawClientId.trim() : '';
    if (!isGaClientId(clientId)) continue;

    const consent = getStoredConsent()?.state;
    if (consent?.analytics_storage !== 'granted') return undefined;
    const sessionId = Number(rawSessionId);
    if (!Number.isSafeInteger(sessionId) || sessionId <= 0) continue;
    const primaryIntent = readIntentContextFromDocumentCookie(
      document.cookie,
      INTENT_CONTEXT_COOKIE,
    )?.intent;
    return {
      clientId,
      sessionId,
      ...(primaryIntent ? { primaryIntent } : {}),
      ...currentBrowserPageContext(),
      engagementTimeMsec: takeEngagement(grant),
      consent: {
        analyticsStorage: 'granted',
        adUserData: consent.ad_user_data,
        adPersonalization: consent.ad_personalization,
      },
    };
  }
  return undefined;
}

/** Return consent-gated GA identifiers for server-side Measurement Protocol delivery. */
export async function getGoogleAnalyticsContext(
  timeoutOrOptions: number | { timeoutMs?: number; forceRefresh?: boolean } = 5_000,
): Promise<ClientAnalyticsContext | undefined> {
  const grant = getStoredConsent()?.timestamp;
  // A checkout can begin during iframe startup. Spend only the caller's
  // existing time budget and re-check the grant after the ready signal.
  if (
    grant &&
    browserDestination() &&
    !window.gtag &&
    typeof timeoutOrOptions !== 'number' &&
    timeoutOrOptions.forceRefresh
  ) {
    const budget = timeoutOrOptions.timeoutMs ?? 5000;
    const deadline = Date.now() + budget;
    await new Promise<void>((resolve) => {
      const finish = () => {
        window.removeEventListener(ANALYTICS_TAG_READY_EVENT, finish);
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(finish, budget);
      window.addEventListener(ANALYTICS_TAG_READY_EVENT, finish);
    });
    if (getStoredConsent()?.timestamp !== grant) return undefined;
    timeoutOrOptions = { ...timeoutOrOptions, timeoutMs: Math.max(0, deadline - Date.now()) };
  }
  if (!grant || !browserDestination() || !window.gtag) {
    clearGoogleAnalyticsContextCache();
    return undefined;
  }

  if (contextGrant !== grant) {
    clearGoogleAnalyticsContextCache();
    contextGrant = grant;
  }
  const options =
    typeof timeoutOrOptions === 'number'
      ? { timeoutMs: timeoutOrOptions, forceRefresh: false }
      : {
          timeoutMs: timeoutOrOptions.timeoutMs ?? 5_000,
          forceRefresh: false,
          ...timeoutOrOptions,
        };
  if (
    !options.forceRefresh &&
    cachedAnalyticsContext &&
    cachedAnalyticsContext.expiresAt > Date.now()
  ) {
    return {
      ...cachedAnalyticsContext.value,
      ...currentBrowserPageContext(),
      engagementTimeMsec: takeEngagement(grant),
    };
  }

  const epoch = contextEpoch;
  const deadline = Date.now() + Math.max(0, options.timeoutMs);
  // Don't inherit a short auth lookup's deadline, or make checkout wait for a long lookup.
  if (
    !analyticsContextResolution ||
    Math.abs(analyticsContextResolution.deadline - deadline) > 25
  ) {
    analyticsContextResolution = {
      deadline,
      promise: resolveGoogleAnalyticsContext(deadline, epoch, grant),
    };
  }
  const resolution = analyticsContextResolution;
  const context = await resolution.promise;
  if (!context && options.forceRefresh)
    console.info('[Analytics] context unavailable', { reason: 'pair_incomplete' });
  if (contextEpoch !== epoch || getStoredConsent()?.timestamp !== grant) {
    if (analyticsContextResolution === resolution) clearGoogleAnalyticsContextCache();
    return undefined;
  }
  if (analyticsContextResolution === resolution) {
    analyticsContextResolution = undefined;
    if (context?.sessionId && browserDestination()) {
      cachedAnalyticsContext = { value: context, expiresAt: Date.now() + CONTEXT_CACHE_MS };
    }
  }
  return context && epoch === contextEpoch && browserDestination()
    ? { ...context, ...currentBrowserPageContext() }
    : undefined;
}
