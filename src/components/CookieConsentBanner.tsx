'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import {
  CONSENT_PREFERENCES_REQUESTED_EVENT,
  CONSENT_UPDATED_EVENT,
  TRUSTPILOT_CONSENT_UPDATED_EVENT,
  consentStateFromPreferences,
  getGrantedConsent,
  getStoredConsent,
  hasConsentChoice,
  saveConsent,
  updateGoogleConsent,
  type ConsentPreferences,
  type ConsentState,
} from '@/lib/consent';

const rejectedPreferences: ConsentPreferences = {
  analytics: false,
  advertising: false,
  referrals: false,
  trustpilot: false,
};

export default function CookieConsentBanner() {
  const [showBanner, setShowBanner] = useState(false);
  const [managing, setManaging] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [preferences, setPreferences] = useState(rejectedPreferences);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const t = useTranslations('CookieConsent');
  const locale = useLocale();

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!hasConsentChoice()) setShowBanner(true);
    }, 500);

    const showPreferences = () => {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      const saved = getStoredConsent()?.preferences;
      setPreferences(saved ?? rejectedPreferences);
      setManaging(true);
      setCustomizing(true);
      setShowBanner(true);
    };
    const syncPreferences = () => {
      const saved = getStoredConsent()?.preferences;
      setPreferences(saved ?? rejectedPreferences);
      setShowBanner(Boolean(!saved || previousFocusRef.current));
    };

    window.addEventListener(CONSENT_PREFERENCES_REQUESTED_EVENT, showPreferences);
    window.addEventListener(CONSENT_UPDATED_EVENT, syncPreferences);
    window.addEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, syncPreferences);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(CONSENT_PREFERENCES_REQUESTED_EVENT, showPreferences);
      window.removeEventListener(CONSENT_UPDATED_EVENT, syncPreferences);
      window.removeEventListener(TRUSTPILOT_CONSENT_UPDATED_EVENT, syncPreferences);
    };
  }, []);

  useEffect(() => {
    if (showBanner && customizing) titleRef.current?.focus();
  }, [showBanner, customizing]);

  const closePreferences = () => {
    const trigger = previousFocusRef.current;
    previousFocusRef.current = null;
    setShowBanner(!hasConsentChoice());
    setCustomizing(false);
    setManaging(false);
    trigger?.focus();
  };

  const applyChoice = (state: ConsentState, selected: ConsentPreferences) => {
    if (saveConsent(state, selected)) updateGoogleConsent(state);
    closePreferences();
  };

  if (!showBanner) return null;

  const acceptAll = () =>
    applyChoice(getGrantedConsent(), {
      analytics: true,
      advertising: true,
      referrals: true,
      trustpilot: true,
    });
  const rejectAll = () => {
    applyChoice(consentStateFromPreferences(rejectedPreferences), rejectedPreferences);
  };
  const saveCustom = () => applyChoice(consentStateFromPreferences(preferences), preferences);

  return (
    <div className="fixed inset-x-0 bottom-0 z-[100] flex justify-center p-0 sm:p-5">
      <div
        className="max-h-dvh w-full overflow-y-auto overscroll-contain rounded-t-3xl border border-base-300 bg-base-100 p-5 shadow-2xl sm:max-h-[calc(100dvh-2.5rem)] sm:max-w-2xl sm:rounded-3xl sm:p-7"
        role="dialog"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && (managing || customizing)) closePreferences();
        }}
        aria-labelledby="cookie-consent-title"
        aria-describedby="cookie-consent-description"
      >
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-base-300 sm:hidden" />
        <h2
          ref={titleRef}
          id="cookie-consent-title"
          tabIndex={-1}
          className="text-xl font-bold text-base-content sm:text-2xl"
        >
          {t('title')}
        </h2>
        <p id="cookie-consent-description" className="mt-2 text-sm leading-6 text-base-content/80">
          {t('message')}{' '}
          <Link href={`/${locale}/privacy-policy`} className="link link-primary font-medium">
            {t('privacyLink')}
          </Link>
        </p>

        {customizing && (
          <div className="mt-5 space-y-3" aria-label={t('customize')}>
            <label className="flex min-h-14 cursor-pointer items-start justify-between gap-4 rounded-2xl border border-base-300 p-4">
              <span>
                <span className="block font-semibold">{t('referralsTitle')}</span>
                <span className="mt-1 block text-sm text-base-content/70">
                  {t('referralsDescription')}
                </span>
              </span>
              <input
                type="checkbox"
                className="toggle toggle-primary mt-1"
                checked={preferences.referrals === true}
                onChange={(event) =>
                  setPreferences((current) => ({ ...current, referrals: event.target.checked }))
                }
              />
            </label>
            <label className="flex min-h-14 cursor-pointer items-start justify-between gap-4 rounded-2xl border border-base-300 p-4">
              <span>
                <span className="block font-semibold">{t('analyticsTitle')}</span>
                <span className="mt-1 block text-sm text-base-content/70">
                  {t('analyticsDescription')}
                </span>
              </span>
              <input
                type="checkbox"
                className="toggle toggle-primary mt-1"
                checked={preferences.analytics}
                onChange={(event) =>
                  setPreferences((current) => ({ ...current, analytics: event.target.checked }))
                }
              />
            </label>
            <label className="flex min-h-14 cursor-pointer items-start justify-between gap-4 rounded-2xl border border-base-300 p-4">
              <span>
                <span className="block font-semibold">{t('advertisingTitle')}</span>
                <span className="mt-1 block text-sm text-base-content/70">
                  {t('advertisingDescription')}
                </span>
              </span>
              <input
                type="checkbox"
                className="toggle toggle-primary mt-1"
                checked={preferences.advertising}
                onChange={(event) =>
                  setPreferences((current) => ({ ...current, advertising: event.target.checked }))
                }
              />
            </label>
            <label className="flex min-h-14 cursor-pointer items-start justify-between gap-4 rounded-2xl border border-base-300 p-4">
              <span>
                <span className="block font-semibold">{t('trustpilotTitle')}</span>
                <span className="mt-1 block text-sm text-base-content/70">
                  {t('trustpilotDescription')}
                </span>
              </span>
              <input
                type="checkbox"
                className="toggle toggle-primary mt-1"
                checked={preferences.trustpilot === true}
                onChange={(event) =>
                  setPreferences((current) => ({ ...current, trustpilot: event.target.checked }))
                }
              />
            </label>
          </div>
        )}

        <div className={`mt-6 grid gap-3 ${customizing ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
          {customizing ? (
            <>
              <button
                type="button"
                className="btn btn-outline min-h-11"
                onClick={managing ? closePreferences : () => setCustomizing(false)}
              >
                {t(managing ? 'closePreferences' : 'back')}
              </button>
              <button type="button" className="btn btn-primary min-h-11" onClick={saveCustom}>
                {t('savePreferences')}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-primary min-h-11" onClick={acceptAll}>
                {t('acceptAll')}
              </button>
              <button
                type="button"
                className="btn btn-outline btn-primary min-h-11"
                onClick={rejectAll}
              >
                {t('rejectAll')}
              </button>
              <button
                type="button"
                className="btn btn-ghost min-h-11"
                onClick={() => setCustomizing(true)}
              >
                {t('customize')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
