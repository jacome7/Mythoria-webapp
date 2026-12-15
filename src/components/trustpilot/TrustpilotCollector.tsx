'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { trackTrustpilot } from '@/lib/trustpilot/analytics';
import TrustpilotProfileLink from './TrustpilotProfileLink';
import styles from './TrustpilotCommunitySection.module.css';

const WIDGET_ORIGIN = 'https://widget.trustpilot.com';
const BOOTSTRAP_URL = `${WIDGET_ORIGIN}/bootstrap/v5/tp.widget.bootstrap.min.js`;
const WIDGET_HEIGHT = '52px';
const TIMEOUT_MS = 8_000;

type TrustpilotWidgetApi = { loadFromElement: (element: HTMLElement) => void };
type CollectorStatus = 'idle' | 'loading' | 'loaded' | 'failed';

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
    // A later explicit request can recover from a temporary network or script failure.
    bootstrap = undefined;
    throw error;
  });

  return bootstrap;
}

export default function TrustpilotCollector() {
  const locale = useLocale();
  const t = useTranslations('Trustpilot');
  const id = useId();
  const frameHost = useRef<HTMLDivElement>(null);
  const [allowed, setAllowed] = useState(false);
  const [status, setStatus] = useState<CollectorStatus>('idle');

  useEffect(() => {
    const host = frameHost.current;
    if (!allowed || !host) return;

    let active = true;
    let settled = false;
    let frameTimeout: number | undefined;

    function settle(result: 'loaded' | 'failed') {
      if (settled || !active) return;
      settled = true;
      window.clearTimeout(frameTimeout);
      if (result === 'failed') host?.replaceChildren();
      setStatus(result);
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
      void loadBootstrap()
        .then((api) => {
          if (!active || settled || !host.isConnected) return;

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
            { rootMargin: '160px 0px' },
          );

    if (observer) observer.observe(host);
    else queueMicrotask(() => settle('failed'));

    return () => {
      active = false;
      observer?.disconnect();
      window.clearTimeout(frameTimeout);
      host.removeEventListener('load', onFrameLoad, true);
      host.removeEventListener('error', onFrameError, true);
      document.removeEventListener('securitypolicyviolation', onSecurityPolicyViolation);
      host.replaceChildren();
    };
  }, [allowed, locale]);

  return (
    <div className={styles.collector}>
      <p className={styles.notice} id={`${id}-notice`}>
        {t('widgetNotice')}{' '}
        <Link href={`/${locale}/privacy-policy`} className={styles.textLink}>
          {t('privacyLink')}
        </Link>
      </p>
      <button
        type="button"
        className={`${styles.permission} ${allowed ? styles.withdraw : ''}`}
        aria-describedby={`${id}-notice`}
        aria-controls={`${id}-widget`}
        onClick={() => {
          setAllowed(!allowed);
          setStatus(allowed ? 'idle' : 'loading');
        }}
      >
        {t(allowed ? 'widgetHide' : 'widgetLoad')}
      </button>
      <div id={`${id}-widget`} className={styles.widget} aria-busy={status === 'loading'}>
        <div ref={frameHost} className={status === 'loaded' ? '' : styles.pendingWidget} />
        {status === 'loading' && (
          <span className="loading loading-dots loading-sm self-center" aria-hidden="true" />
        )}
        {status === 'failed' && (
          <div className={styles.widgetError} role="status">
            {t('widgetError')}{' '}
            <TrustpilotProfileLink placement="community" className={styles.textLink}>
              {t('profileLink')}
            </TrustpilotProfileLink>
          </div>
        )}
      </div>
    </div>
  );
}
