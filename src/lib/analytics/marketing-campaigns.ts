import { SUPPORTED_LOCALES } from '@/config/locales';
import type { StoryIntent } from '@/constants/intents';

const landingIntents = {
  'personalized-books': 'kids',
  'kids-adventures': 'kids_adventures',
  romance: 'romance',
  'sports-teams': 'sports_teams',
  grandparents: 'grandparents',
  'supportive-stories': 'neurodiversity',
  'family-travel': 'family_travels',
  'brand-search': 'kids',
} as const satisfies Record<string, StoryIntent>;

type CampaignLandingKey = keyof typeof landingIntents;

export function marketingCampaignLanding(locale: string, key: string) {
  if (!SUPPORTED_LOCALES.includes(locale) || !Object.hasOwn(landingIntents, key)) return undefined;
  const landingKey = key as CampaignLandingKey;
  return { key: landingKey, intent: landingIntents[landingKey] };
}

export function marketingCampaignPath(pathname: string) {
  const match = pathname.match(/^\/([^/]+)\/campaign\/([^/]+)$/);
  return match && marketingCampaignLanding(match[1], match[2]);
}
