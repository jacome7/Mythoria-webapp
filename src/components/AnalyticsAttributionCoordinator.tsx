'use client';

import { prepareAuthEntry, clearPreparedAuthEntry } from '@/lib/analytics/auth-entry-client';
import { useUser } from '@clerk/nextjs';
import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { clearGoogleAnalyticsContextCache, getGoogleAnalyticsContext } from '@/lib/analytics';
import {
  ANALYTICS_TAG_READY_EVENT,
  ANALYTICS_URL_CLEANED_EVENT,
} from '@/lib/analytics/destinations';
import { landingAcquisition, stageAcquisition } from '@/lib/analytics/acquisition';
import { observeEngagement } from '@/lib/analytics/engagement';
import {
  canMeasureGaPage,
  sanitizeVendorPublicPath,
  sanitizeAnalyticsPathname,
} from '@/lib/analytics/page-context';
import {
  captureAnalyticsAttribution,
  clearAnalyticsAttributionReceipt,
} from '@/lib/analytics/receipt-client';
import { CAMPAIGN_QUERY_KEYS } from '@/lib/campaign-context';
import { getSignupHandoffParam, SIGNUP_HANDOFF_PARAM } from '@/lib/auth-return';
import { CONSENT_UPDATED_EVENT, getStoredConsent, type ConsentUpdatedDetail } from '@/lib/consent';

const LINK_RETRY_DELAYS_MS = [0, 250, 500, 1_000, 2_000] as const;
// GA signup may already be claimed while account linkage succeeds.
const PENDING_SIGN_UP_RETRY_DELAYS_MS = [
  0, 250, 500, 1_000, 2_000, 5_000, 15_000, 30_000, 60_000, 60_000, 60_000, 70_000,
] as const;

function clearCampaignFromCurrentUrl(preserveShare = true): void {
  const url = new URL(window.location.href);
  if (
    preserveShare &&
    /^\/[a-z]{2}-[A-Z]{2}\/(?:p|s|stories\/read)\//.test(url.pathname) &&
    url.searchParams.get('utm_campaign') === 'story_share'
  )
    return;
  const originalSearch = url.search;
  for (const key of [
    ...CAMPAIGN_QUERY_KEYS,
    // Cleanup only. These identifiers must never enter acquisition or redirect payloads.
    'olref',
    'gad_source',
    'gad_campaignid',
    'landing_path',
    'landingPath',
    'landing_slug',
    'landingSlug',
    'primary_intent',
    'primaryIntent',
  ]) {
    url.searchParams.delete(key);
  }
  if (url.search !== originalSearch) {
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }
}

async function linkAttribution(
  endpoint: string,
  requireAnalytics: boolean,
  isActive = () => true,
): Promise<boolean> {
  const delays = requireAnalytics ? PENDING_SIGN_UP_RETRY_DELAYS_MS : [0, 1000, 5000];
  let signupPending = false;
  for (const [index, delayMs] of delays.entries()) {
    if (index === LINK_RETRY_DELAYS_MS.length && !signupPending) return false;
    if (delayMs) await new Promise((resolve) => window.setTimeout(resolve, delayMs));
    if (
      !isActive() ||
      (requireAnalytics && getStoredConsent()?.state.analytics_storage !== 'granted')
    ) {
      return false;
    }
    try {
      const response = await fetch(endpoint, { method: 'POST', keepalive: true });
      if (response.status === 401 || response.status >= 500) continue;
      if (!response.ok) return false;
      const result = (await response.json().catch(() => null)) as {
        linked?: boolean;
        signUpPending?: boolean;
      } | null;
      signupPending = result?.signUpPending === true;
      if (requireAnalytics && (result?.linked !== true || signupPending)) continue;
      return true;
    } catch {
      // A short retry covers browser navigation and Clerk hydration races.
    }
  }
  return false;
}

export default function AnalyticsAttributionCoordinator() {
  useEffect(observeEngagement, []);
  const pathname = usePathname();
  const { isLoaded, isSignedIn, user } = useUser();
  const author = isLoaded && isSignedIn ? user?.id : undefined;
  const currentAuthor = useRef(author);
  currentAuthor.current = author;
  const linkedAuthor = useRef<string | undefined>(undefined);
  const linkedEmailAuthor = useRef<string | undefined>(undefined);
  const lastCapture = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!author || /\/sign-up(?:\/|$)/.test(pathname)) return;
    const url = new URL(window.location.href);
    const reference = getSignupHandoffParam(url.searchParams.get(SIGNUP_HANDOFF_PARAM));
    if (!reference) return;
    let active = true;
    const finish = async () => {
      for (const delay of PENDING_SIGN_UP_RETRY_DELAYS_MS) {
        if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay));
        if (!active || currentAuthor.current !== author) return;
        if (getStoredConsent()?.state.analytics_storage !== 'granted') break;
        try {
          const response = await fetch('/api/analytics/attribution/link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ signupReference: reference }),
            keepalive: true,
          });
          if (response.status === 401 || response.status >= 500) continue;
          const result = (await response.json()) as { signUpPending?: boolean };
          if (!result.signUpPending) break;
        } catch {
          // Clerk hydration and the author transaction can briefly race the return.
        }
      }
      if (!active || currentAuthor.current !== author) return;
      const current = new URL(window.location.href);
      if (current.searchParams.get(SIGNUP_HANDOFF_PARAM) !== reference) return;
      current.searchParams.delete(SIGNUP_HANDOFF_PARAM);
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
  }, [author, pathname]);

  useEffect(() => {
    if (!author) {
      linkedEmailAuthor.current = undefined;
      linkedAuthor.current = undefined;
      return;
    }
    clearPreparedAuthEntry();
    if (linkedEmailAuthor.current !== author) {
      linkedEmailAuthor.current = author;
      void linkAttribution(
        '/api/email-campaign-attribution/link',
        false,
        () => currentAuthor.current === author,
      ).then((ok) => {
        if (!ok && linkedEmailAuthor.current === author) linkedEmailAuthor.current = undefined;
      });
    }
  }, [author]);

  useEffect(() => {
    let disposed = false;
    let enriched = false;
    let linking: number | undefined;
    let enrichmentTimers: number[] = [];
    const clearEnrichmentTimers = () => {
      enrichmentTimers.forEach((timer) => window.clearTimeout(timer));
      enrichmentTimers = [];
    };
    const capture = async (includeCurrentCampaign: boolean, force = false) => {
      const grant = getStoredConsent();
      if (grant?.state.analytics_storage !== 'granted') return;
      const active = () => !disposed && getStoredConsent()?.timestamp === grant.timestamp;
      const url = new URL(window.location.href);
      const safePath = sanitizeAnalyticsPathname(url.pathname);
      const signature = [grant.timestamp, safePath, includeCurrentCampaign ? url.search : ''].join(
        ':',
      );
      const signedInAuthor = currentAuthor.current;
      if (!force && lastCapture.current === signature && signedInAuthor === linkedAuthor.current)
        return;
      lastCapture.current = signature;

      const campaign = includeCurrentCampaign
        ? landingAcquisition(url.searchParams, grant.preferences?.advertising === true)
        : undefined;
      // Release the isolated frame immediately, even when receipt persistence is slow.
      if (includeCurrentCampaign) {
        // A new campaign can arrive inside the same GA session.
        if (campaign?.utm_source) clearPreparedAuthEntry();
        if (campaign && safePath === url.pathname)
          stageAcquisition(grant.timestamp, safePath, campaign);
        clearCampaignFromCurrentUrl();
        const cleaned = new URL(window.location.href);
        if (
          cleaned.search &&
          sanitizeVendorPublicPath(cleaned.pathname) &&
          !canMeasureGaPage(cleaned, document.referrer)
        ) {
          console.info('[Analytics] signup', { reason: 'landing_parameters_blocked' });
        }
        window.dispatchEvent(new Event(ANALYTICS_URL_CLEANED_EVENT));
      }
      const analyticsContext = await getGoogleAnalyticsContext({ timeoutMs: 500 });
      if (!active()) return;

      const captured = await captureAnalyticsAttribution({
        analyticsContext,
        landingPath: safePath,
        campaign,
      });
      if (!active()) return;
      if (!captured) {
        lastCapture.current = undefined;
        return;
      }
      if (analyticsContext?.sessionId) {
        enriched = true;
        if (!signedInAuthor && !currentAuthor.current && analyticsContext.clientId) {
          void prepareAuthEntry(grant.timestamp, {
            clientId: analyticsContext.clientId,
            sessionId: analyticsContext.sessionId,
          });
        }
      }
      if (
        signedInAuthor &&
        linkedAuthor.current !== signedInAuthor &&
        linking !== grant.timestamp
      ) {
        linking = grant.timestamp;
        try {
          if (
            (await linkAttribution(
              '/api/analytics/attribution/link',
              true,
              () => active() && currentAuthor.current === signedInAuthor,
            )) &&
            active() &&
            currentAuthor.current === signedInAuthor
          ) {
            linkedAuthor.current = signedInAuthor;
          }
        } finally {
          if (linking === grant.timestamp) linking = undefined;
        }
      }
    };

    const onConsent = (event: Event) => {
      const { state } = (event as CustomEvent<ConsentUpdatedDetail>).detail;
      clearGoogleAnalyticsContextCache();
      clearEnrichmentTimers();
      enriched = false;
      clearPreparedAuthEntry();
      clearAnalyticsAttributionReceipt();
      linkedAuthor.current = undefined;
      lastCapture.current = undefined;
      if (state.analytics_storage !== 'granted') {
        clearCampaignFromCurrentUrl(false);
        return;
      }
      // A grant starts a new observation window. Earlier navigation and campaign touches are discarded.
      clearCampaignFromCurrentUrl(false);
      window.dispatchEvent(new Event(ANALYTICS_URL_CLEANED_EVENT));
      void capture(false);
      scheduleEnrichment();
    };
    // The receipt can be created before the asynchronously loaded tag has a
    // client/session. Enrich it once the tag is ready, without replaying the URL.
    const scheduleEnrichment = () => {
      clearEnrichmentTimers();
      for (const delay of [250, 1_000, 3_000]) {
        enrichmentTimers.push(
          window.setTimeout(() => {
            if (!enriched) void capture(false, true);
          }, delay),
        );
      }
    };
    const onTagReady = () => {
      clearGoogleAnalyticsContextCache();
      enriched = false;
      // Let the first page view initialize the tag's client identity before reading it.
      scheduleEnrichment();
    };

    const consent = getStoredConsent()?.state;
    if (consent?.analytics_storage === 'granted') {
      void capture(true);
      scheduleEnrichment();
    } else if (consent) clearCampaignFromCurrentUrl(false);

    window.addEventListener(CONSENT_UPDATED_EVENT, onConsent);
    window.addEventListener(ANALYTICS_TAG_READY_EVENT, onTagReady);
    return () => {
      disposed = true;
      clearEnrichmentTimers();
      window.removeEventListener(CONSENT_UPDATED_EVENT, onConsent);
      window.removeEventListener(ANALYTICS_TAG_READY_EVENT, onTagReady);
    };
  }, [author, pathname]);

  return null;
}
