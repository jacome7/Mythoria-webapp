'use client';

import { useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { getStoredConsent, CONSENT_UPDATED_EVENT } from '@/lib/consent';
import { ensureAnalyticsAttributionReceipt } from '@/lib/analytics/receipt-client';
import {
  consumeStoryShareReaderNavigation,
  readStoryShareCampaign,
} from '@/lib/analytics/story-share-reader';

const visibleReadingTime = 10_000;

export default function QualifiedShareOpen({
  publicSlug,
  storyId,
  reader,
  arrival = true,
}: {
  publicSlug?: string;
  storyId?: string;
  reader?: { chapter: number } | { premium: true };
  arrival?: boolean;
}) {
  const pathname = usePathname();
  const search = useSearchParams()?.toString();
  const chapter = reader && 'chapter' in reader ? reader.chapter : undefined;
  const premium = Boolean(reader && 'premium' in reader);

  useEffect(() => {
    const campaign = readStoryShareCampaign();
    const grant = getStoredConsent();
    if (!campaign || grant?.state.analytics_storage !== 'granted') return;

    const controller = new AbortController();
    const reading = chapter !== undefined || premium;
    let remaining = visibleReadingTime;
    let started: number | undefined;
    let timer: number | undefined;
    let opened = false;
    let qualified = false;
    let scrollIntentAt = -Infinity;
    let interaction = premium
      ? 'page_turn'
      : chapter !== undefined && consumeStoryShareReaderNavigation(campaign.utm_id, grant.timestamp)
        ? 'navigation'
        : undefined;
    const stillConsented = () =>
      !controller.signal.aborted && getStoredConsent()?.timestamp === grant.timestamp;
    const visible = () => document.visibilityState === 'visible';
    const post = async (
      evidence: { event: 'open' } | { event: 'qualified'; interaction: string },
    ): Promise<boolean> => {
      try {
        if (!(await ensureAnalyticsAttributionReceipt()) || !stillConsented() || !visible())
          return false;
        const response = await fetch('/api/analytics/qualified-share', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...evidence,
            slug: publicSlug,
            storyId,
            campaign,
            ...(evidence.event === 'qualified'
              ? {
                  reader: premium ? { premium: true } : { chapter },
                  visibleMsec: visibleReadingTime,
                }
              : {}),
          }),
          signal: evidence.event === 'qualified' ? controller.signal : undefined,
          keepalive: evidence.event === 'open',
          referrerPolicy: 'no-referrer',
        });
        return response.ok;
      } catch {
        return false;
      }
    };

    const observe = () => {
      if (!stillConsented()) return;
      window.clearTimeout(timer);
      if (!visible()) {
        if (started !== undefined)
          remaining = Math.max(0, remaining - (performance.now() - started));
        started = undefined;
        return;
      }
      if (arrival && !opened) {
        opened = true;
        void post({ event: 'open' }).then((success) => {
          opened = success;
        });
      }
      if (!reading || qualified) return;
      started ??= performance.now();
      const delay = remaining - (performance.now() - started);
      if (delay > 0) timer = window.setTimeout(observe, Math.ceil(delay));
      else if (interaction) {
        qualified = true;
        void post({ event: 'qualified', interaction }).then((success) => {
          qualified = success;
        });
      }
    };
    const onScroll = () => {
      if (!reading || !visible() || !stillConsented() || performance.now() - scrollIntentAt > 1_000)
        return;
      interaction ??= 'scroll';
      observe();
    };
    const scrollIntent = () => {
      if (visible() && stillConsented()) scrollIntentAt = performance.now();
    };
    const scrollKey = (event: KeyboardEvent) => {
      if (
        ['ArrowDown', 'ArrowUp', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key) &&
        !(
          event.target instanceof Element &&
          event.target.closest('input, textarea, select, [contenteditable]')
        )
      )
        scrollIntent();
    };
    const onConsentChange = () => {
      if (!stillConsented()) {
        controller.abort();
        window.clearTimeout(timer);
      }
    };
    observe();
    document.addEventListener('visibilitychange', observe);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('wheel', scrollIntent, { passive: true });
    document.addEventListener('touchmove', scrollIntent, { passive: true });
    document.addEventListener('pointerdown', scrollIntent, { passive: true });
    document.addEventListener('keydown', scrollKey);
    window.addEventListener(CONSENT_UPDATED_EVENT, onConsentChange);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', observe);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('wheel', scrollIntent);
      document.removeEventListener('touchmove', scrollIntent);
      document.removeEventListener('pointerdown', scrollIntent);
      document.removeEventListener('keydown', scrollKey);
      window.removeEventListener(CONSENT_UPDATED_EVENT, onConsentChange);
    };
  }, [arrival, chapter, pathname, premium, publicSlug, search, storyId]);
  return null;
}
