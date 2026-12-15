'use client';

import { getStoredConsent } from '@/lib/consent';
import { analyticsPrivacyPaused } from './destinations';
import { storyShareFromCampaign } from './story-share';

const navigationKey = 'mythoria:share-reader-navigation';
const campaignKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_id', 'utm_content'] as const;

export function readStoryShareCampaign() {
  if (analyticsPrivacyPaused()) return undefined;
  const search = new URLSearchParams(window.location.search);
  const campaign = Object.fromEntries(campaignKeys.map((key) => [key, search.get(key) ?? '']));
  return storyShareFromCampaign(campaign) ? campaign : undefined;
}

export function storyShareReaderDestination(path: string, entersChapter: boolean): string {
  const campaign = readStoryShareCampaign();
  if (!campaign) return path;
  const grant = getStoredConsent();
  if (grant?.state.analytics_storage !== 'granted') return path;
  if (entersChapter) {
    try {
      sessionStorage.setItem(
        navigationKey,
        JSON.stringify([campaign.utm_id, grant.timestamp, Date.now()]),
      );
    } catch {
      // Scrolling can still qualify the chapter when storage is unavailable.
    }
  }
  return `${path}?${new URLSearchParams(campaign)}`;
}

export function consumeStoryShareReaderNavigation(itemId: string, grant: number): boolean {
  try {
    const raw = sessionStorage.getItem(navigationKey);
    if (!raw) return false;
    sessionStorage.removeItem(navigationKey);
    const [item, choice, occurredAt] = JSON.parse(raw);
    return item === itemId && choice === grant && Date.now() - occurredAt < 15_000;
  } catch {
    return false;
  }
}
