import { SUPPORTED_LOCALES } from '@/config/locales';
import { getLandingPage, type LandingPageTranslationKey } from '@/content/landing-pages';
import { analyticsPrivacyPaused } from './destinations';
import { marketingCampaignPath } from './marketing-campaigns';

const landingSurfaces = {
  'personalized-children-books': 'lp_children',
  'grandparents-stories': 'lp_grandparents',
  'romance-gifts': 'lp_romance',
  'autism-stories': 'lp_autism',
  'workshops-children': 'lp_workshops',
  'supportive-stories': 'lp_supportive',
  'family-travel': 'lp_travel',
  'christmas-gifts': 'lp_christmas',
} as const satisfies Record<LandingPageTranslationKey, string>;

export type AnonymousRequestSurface =
  | (typeof landingSurfaces)[LandingPageTranslationKey]
  | 'home'
  | 'landing'
  | `campaign_${NonNullable<ReturnType<typeof marketingCampaignPath>>['key']}`
  | 'reader'
  | 'creation'
  | 'auth'
  | 'pricing'
  | 'checkout';

export function anonymousRequestSurface(pathname: string): AnonymousRequestSurface | undefined {
  const [, locale, section, action, ...remainder] = pathname.replace(/\/$/, '').split('/');
  if (!SUPPORTED_LOCALES.includes(locale)) return undefined;
  if (!section) return 'home';
  const campaign = marketingCampaignPath(pathname);
  if (campaign) return `campaign_${campaign.key}`;
  if (section === 'lp') {
    if (!action) return 'landing';
    const page = remainder.length === 0 && getLandingPage(locale, action);
    return page ? landingSurfaces[page.translationKey] : undefined;
  }
  if (section === 'p' || section === 's' || (section === 'stories' && action === 'read'))
    return action ? 'reader' : undefined;
  if (section === 'tell-your-story') return 'creation';
  if (section === 'sign-up' || section === 'sign-in') return 'auth';
  if (section === 'pricing' && !action) return 'pricing';
  if ((section === 'buy-credits' && !action) || (section === 'stories' && action === 'print'))
    return 'checkout';
  return undefined;
}

export function eligibleAnonymousDocument(headers: Headers): boolean {
  return (
    headers.get('sec-fetch-dest') === 'document' &&
    headers.get('sec-fetch-mode') === 'navigate' &&
    !headers.has('rsc') &&
    !headers.has('next-router-prefetch') &&
    !headers.has('next-router-segment-prefetch') &&
    ![headers.get('purpose'), headers.get('sec-purpose')].some((value) =>
      value?.includes('prefetch'),
    ) &&
    !/bot|crawl|spider|preview|headless|facebookexternalhit|uptimerobot/i.test(
      headers.get('user-agent') ?? '',
    )
  );
}

export function anonymousAnalyticsEnabled(): boolean {
  return (
    !analyticsPrivacyPaused() &&
    process.env.ANONYMOUS_ANALYTICS_ENABLED === 'true' &&
    process.env.NEXT_PUBLIC_BASE_URL === 'https://mythoria.pt' &&
    process.env.NODE_ENV === 'production'
  );
}
