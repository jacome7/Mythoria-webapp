'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { clearGoogleAnalyticsContextCache } from '@/lib/analytics';
import {
  ANALYTICS_TAG_READY_EVENT,
  ANALYTICS_URL_CLEANED_EVENT,
  getBrowserMeasurementId,
} from '@/lib/analytics/destinations';
import { canMeasureGaPage } from '@/lib/analytics/page-context';
import {
  ANALYTICS_WITHDRAWAL_CHANGED_EVENT,
  hasPendingAnalyticsWithdrawal,
} from '@/lib/analytics/receipt-client';
import { CONSENT_UPDATED_EVENT, getStoredConsent, observeConsentChanges } from '@/lib/consent';

const TAG_ID = 'mythoria-audit-google-tag';

export default function GoogleAnalytics() {
  const pathname = usePathname();
  const refresh = useRef<(() => void) | null>(null);
  useEffect(observeConsentChanges, []);
  useEffect(() => {
    const id = getBrowserMeasurementId(window.location.origin);
    const frameOrigin = document.body.dataset.ga4Frame;
    if (!id || !frameOrigin || typeof MessageChannel === 'undefined') return;
    if (frameOrigin === window.location.origin) return;
    if (
      window.location.origin === 'https://mythoria.pt'
        ? frameOrigin !== 'https://www.mythoria.pt'
        : !/^http:\/\/localhost:\d+$/.test(frameOrigin) || window.location.hostname !== 'localhost'
    )
      return;
    const globals = window as unknown as Record<string, unknown>;
    const disableKey = 'ga-disable-' + id;
    let dispose: (() => void) | undefined;
    let activeGrant: number | undefined;
    const allowed = () =>
      getBrowserMeasurementId(window.location.origin) === id &&
      getStoredConsent()?.state.analytics_storage === 'granted' &&
      !hasPendingAnalyticsWithdrawal('analytics') &&
      canMeasureGaPage(new URL(window.location.href), document.referrer);
    const stop = () => {
      globals[disableKey] = true;
      dispose?.();
      dispose = undefined;
      activeGrant = undefined;
      clearGoogleAnalyticsContextCache();
    };
    const sync = () => {
      const grant = getStoredConsent()?.timestamp;
      if (!grant || !allowed()) return stop();
      if (dispose && activeGrant === grant) return;
      if (dispose) stop();
      activeGrant = grant;
      const frame = document.createElement('iframe');
      const current = () =>
        frame.isConnected &&
        activeGrant === grant &&
        getStoredConsent()?.timestamp === grant &&
        allowed();
      frame.id = TAG_ID;
      frame.hidden = true;
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.title = 'Analytics';
      frame.src = frameOrigin + '/api/analytics/frame';
      const { port1, port2 } = new MessageChannel();
      const callbacks = new Map<number, (value: unknown) => void>();
      let sequence = 0;
      const dispatch = (type: unknown, name?: unknown, params?: unknown, callback?: unknown) => {
        if (!current() || globals[disableKey] !== false) return false;
        if (type === 'event') port1.postMessage({ type, name, params });
        if (type === 'get' && name === id && typeof callback === 'function') {
          const key = ++sequence;
          callbacks.set(key, (value) => callback(value));
          callbacks.delete(key - 32);
          port1.postMessage({ type, field: params, key });
        }
      };
      port1.onmessage = ({ data }) => {
        if (!current()) return;
        if (data?.blocked === true) {
          console.info('[Analytics] signup', { reason: 'ga_tag_blocked' });
          return;
        }
        if (data?.ready === true) {
          globals[disableKey] = false;
          window.gtag = Object.assign(dispatch, { consentGrant: grant });
          window.dispatchEvent(new Event(ANALYTICS_TAG_READY_EVENT));
        } else if (callbacks.has(data?.key)) {
          callbacks.get(data.key)?.(data.value);
          callbacks.delete(data.key);
        }
      };
      frame.onerror = () => {
        if (current()) console.info('[Analytics] signup', { reason: 'ga_tag_blocked' });
      };
      frame.onload = () => {
        if (current()) frame.contentWindow?.postMessage({ id, grant }, frameOrigin, [port2]);
      };
      dispose = () => {
        port1.close();
        port2.close();
        callbacks.clear();
        frame.remove();
        if (window.gtag === dispatch) delete (window as Partial<Window>).gtag;
      };
      document.body.append(frame);
    };
    refresh.current = sync;
    sync();
    window.addEventListener(CONSENT_UPDATED_EVENT, sync);
    window.addEventListener(ANALYTICS_WITHDRAWAL_CHANGED_EVENT, sync);
    window.addEventListener(ANALYTICS_URL_CLEANED_EVENT, sync);
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    window.addEventListener('pagehide', stop);
    window.addEventListener('pageshow', sync);
    return () => {
      stop();
      refresh.current = null;
      window.removeEventListener(CONSENT_UPDATED_EVENT, sync);
      window.removeEventListener(ANALYTICS_WITHDRAWAL_CHANGED_EVENT, sync);
      window.removeEventListener(ANALYTICS_URL_CLEANED_EVENT, sync);
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('pageshow', sync);
    };
  }, []);
  useEffect(() => refresh.current?.(), [pathname]);
  return null;
}
