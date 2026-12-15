import { notFound } from 'next/navigation';
import { getHomepageLandingPageGuides } from '@/content/landing-pages';
import { marketingCampaignLanding } from '@/lib/analytics/marketing-campaigns';
import HomePageClient from '../../HomePageClient';

export const metadata = { robots: { index: false, follow: true } };

export default async function CampaignLandingPage({
  params,
}: {
  params: Promise<{ locale: string; key: string }>;
}) {
  const { locale, key } = await params;
  if (!marketingCampaignLanding(locale, key)) notFound();
  return (
    <HomePageClient homepageGuides={getHomepageLandingPageGuides(locale)} storyTemplatesEnabled />
  );
}
