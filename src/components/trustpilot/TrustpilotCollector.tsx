'use client';

import {
  CONSENT_UPDATED_EVENT,
  TRUSTPILOT_CONSENT_UPDATED_EVENT,
  getStoredConsent,
} from '@/lib/consent';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { trackTrustpilot } from '@/lib/trustpilot/analytics';
import TrustpilotProfileLink from './TrustpilotProfileLink';
import styles from './TrustpilotCommunitySection.module.css';

const WIDGET_ORIGIN = 'https://widget.trustpilot.com';
const BOOTSTRAP_URL = `${WIDGET_ORIGIN}/bootstrap/v5/tp.widget.bootstrap.min.js`;
const WIDGET_HEIGHT = '52px';
const TIMEOUT_MS = 8_000;

type TrustpilotWidgetApi = { loadFromElement: (element: HTMLElement) => void };

let bootstrap: Promise<TrustpilotWidgetApi> | undefined;

function loadBootstrap(): Promise<TrustpilotWidgetApi> {
  bootstrap ??= new Promise<TrustpilotWidgetApi>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error('Trustpilot widget script unavailable'));
    };
    const timeout = window.setTimeout(fail, TIMEOUT_MS);

    script.async = true;
    script.src = BOOTSTRAP_URL;
    script.referrerPolicy = 'no-referrer';
    script.onerror = fail;
    script.onload = () => {
      const api = (window as Window & { Trustpilot?: TrustpilotWidgetApi }).Trustpilot;
      if (typeof api?.loadFromElement !== 'function') {
        fail();
        return;
      }

      window.clearTimeout(timeout);
      resolve(api);
    };

    document.head.append(script);
  }).catch((error: unknown) => {
    // A later visit can recover from a temporary network or script failure.
    bootstrap = undefined;
    throw error;
  });

  return bootstrap;
}

function subscribe(onChange: () => void) {
  window.addEventListener(CONSENT_UPDATED_EVENT, onChange);
  window.addEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, onChange);
  return () => {
    window.removeEventListener(CONSENT_UPDATED_EVENT, onChange);
    window.removeEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, onChange);
  };
}

function hasPermission() {
  return getStoredConsent()?.preferences?.trustpilot === true;
}

function ReviewLink() {
  const t = useTranslations('Trustpilot');
  return (
    <TrustpilotProfileLink
      placement="community"
      writeReview
      className="btn btn-primary min-h-11 max-w-full rounded-full px-5"
    >
      {t('writeLink')}
    </TrustpilotProfileLink>
  );
}

export default function TrustpilotCollector({ enabled }: { enabled: boolean }) {
  const locale = useLocale();
  const allowed = useSyncExternalStore(subscribe, hasPermission, () => false);
  return (
    <div className={styles.collector}>
      {enabled && allowed ? <OfficialWidget key={locale} locale={locale} /> : <ReviewLink />}
    </div>
  );
}

function OfficialWidget({ locale }: { locale: string }) {
  const frameHost = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const host = frameHost.current;
    if (!host) return;

    let active = true;
    let settled = false;
    let frameTimeout: number | undefined;

    function settle(result: 'loaded' | 'failed') {
      if (settled || !active) return;
      settled = true;
      window.clearTimeout(frameTimeout);
      if (result === 'failed') host?.replaceChildren();
      if (result === 'loaded') setLoaded(true);
      trackTrustpilot(
        `trustpilot_collector_${result === 'loaded' ? 'loaded' : 'error'}`,
        'community',
        locale,
      );
    }

    const onFrameLoad = (event: Event) => {
      if (
        event.target instanceof HTMLIFrameElement &&
        event.target.src.startsWith(`${WIDGET_ORIGIN}/`)
      ) {
        settle('loaded');
      }
    };
    const onFrameError = () => settle('failed');
    const onSecurityPolicyViolation = (event: SecurityPolicyViolationEvent) => {
      if (
        event.disposition === 'enforce' &&
        (event.blockedURI === WIDGET_ORIGIN || event.blockedURI.startsWith(`${WIDGET_ORIGIN}/`))
      ) {
        settle('failed');
      }
    };
    host.addEventListener('load', onFrameLoad, true);
    host.addEventListener('error', onFrameError, true);
    document.addEventListener('securitypolicyviolation', onSecurityPolicyViolation);

    const start = () => {
      if (!active || !hasPermission()) return;
      void loadBootstrap()
        .then((api) => {
          if (!active || settled || !host.isConnected || !hasPermission()) return;

          // Insert the vendor markup only after the bootstrap has finished scanning the page.
          const placeholder = document.createElement('div');
          placeholder.className = 'trustpilot-widget';
          Object.assign(placeholder.dataset, {
            locale,
            templateId: '56278e9abfbbba0bdcd568bc',
            businessunitId: '6895c2666fc1584e61ce8d43',
            styleHeight: WIDGET_HEIGHT,
            styleWidth: '100%',
          });
          host.append(placeholder);
          frameTimeout = window.setTimeout(() => settle('failed'), TIMEOUT_MS);
          api.loadFromElement(placeholder);
        })
        .catch(() => settle('failed'));
    };

    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            ([entry]) => {
              if (!active || !entry?.isIntersecting) return;
              observer?.disconnect();
              start();
            },
            { rootMargin: '480px 0px' },
          );

    if (observer) observer.observe(host);
    else start();

    return () => {
      active = false;
      observer?.disconnect();
      window.clearTimeout(frameTimeout);
      host.removeEventListener('load', onFrameLoad, true);
      host.removeEventListener('error', onFrameError, true);
      document.removeEventListener('securitypolicyviolation', onSecurityPolicyViolation);
      host.replaceChildren();
    };
  }, [locale]);

  return (
    <>
      {!loaded && <ReviewLink />}
      <div
        ref={frameHost}
        className={styles.widget}
        style={{ visibility: loaded ? 'visible' : 'hidden' }}
      />
    </>
  );
}
