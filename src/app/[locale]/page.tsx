import HomePageClient from './HomePageClient';
import { christmasGiftPhase } from '@/lib/christmas-gifts';
import type { Metadata } from 'next';
import { getNow, getTranslations } from 'next-intl/server';
import { buildStaticPageMetadata } from '@/lib/static-page-metadata';
import { getHomepageLandingPageGuides } from '@/content/landing-pages';
import TrustpilotCommunitySection from '@/components/trustpilot/TrustpilotCommunitySection';
import { getTrustpilotConfig } from '@/lib/trustpilot/config';

export const dynamic = 'force-dynamic';

interface HomePageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'Metadata' });

  return buildStaticPageMetadata({
    locale,
    path: '',
    title: t('title'),
    description: t('description'),
  });
}

export default async function Home({ params }: HomePageProps) {
  const { locale } = await params;
  const homepageGuides = getHomepageLandingPageGuides(locale);
  const now = await getNow();
  const { homepage, collector, established } = getTrustpilotConfig();

  return (
    <HomePageClient
      homepageGuides={homepageGuides}
      storyTemplatesEnabled
      initialGiftPhase={christmasGiftPhase(now.getTime())}
      trustpilotCommunity={
        homepage ? (
          <TrustpilotCommunitySection collector={collector} established={established} />
        ) : null
      }
    />
  );
}
