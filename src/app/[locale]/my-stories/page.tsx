'use client';

import { useEffect, useState } from 'react';
import { Show } from '@clerk/nextjs';
import { Link } from '@/i18n/routing';
import RegistrationLink, { SignInLink } from '@/components/RegistrationLink';
import { Plus, Printer } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import MyStoriesTable from '@/components/MyStoriesTable';
import CreditsDisplay from '@/components/CreditsDisplay';
import SurveyRewardBanner from '@/components/surveys/reward/SurveyRewardBanner';
import { usePrintOrderNavigation } from '@/components/print-order/PrintOrderNavigationProvider';
import { AccountBalance } from '@/components/direct-payments/AccountBalance';
import { useDirectPayments } from '@/components/direct-payments/DirectPaymentsProvider';

export default function MyStoriesPage() {
  const locale = useLocale();
  const tMyStoriesPage = useTranslations('MyStoriesPage');
  const tPrintOrder = useTranslations('PrintOrder');
  const directPayments = useDirectPayments();
  const { hasPrintOrders } = usePrintOrderNavigation();
  const [credits, setCredits] = useState<number>(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (directPayments) return;
    const fetchUserData = async () => {
      try {
        const creditsResponse = await fetch('/api/my-credits');
        if (creditsResponse.ok) {
          const creditsData = await creditsResponse.json();
          setCredits(creditsData.currentBalance || 0);
        }
      } catch (error) {
        console.error('Error fetching user data:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchUserData();
  }, [directPayments]);

  if (!directPayments && loading) {
    return (
      <div className="container mx-auto px-4 py-8">
        <div className="flex justify-center items-center min-h-96">
          <span className="loading loading-spinner loading-lg"></span>
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-2 py-8 sm:px-4">
      <Show when="signed-out">
        <div className="text-center space-y-6">
          <h1 className="text-4xl font-bold">{tMyStoriesPage('signedOut.welcome')}</h1>
          <p className="text-lg text-gray-600">{tMyStoriesPage('signedOut.needSignIn')}</p>
          <div className="space-x-4">
            <SignInLink href={`/${locale}/sign-in`} className="btn btn-primary">
              {tMyStoriesPage('signedOut.signIn')}
            </SignInLink>
            <RegistrationLink href={`/${locale}/sign-up`} className="btn btn-outline">
              {tMyStoriesPage('signedOut.createAccount')}
            </RegistrationLink>
          </div>
        </div>
      </Show>
      <Show when="signed-in">
        <div className="space-y-4">
          <div className="px-1 md:px-0">
            <div className="flex flex-wrap items-center gap-2 sm:justify-end sm:gap-4">
              {hasPrintOrders && (
                <Link
                  href="/print-orders"
                  prefetch={false}
                  className="btn btn-outline btn-sm min-h-9 px-3 text-xs sm:btn-md sm:px-5 sm:text-sm"
                >
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  {tPrintOrder('orders.title')}
                </Link>
              )}
              {directPayments ? (
                <AccountBalance
                  compact
                  className="btn-sm min-h-9 whitespace-nowrap px-3 text-xs sm:btn-md sm:px-5 sm:text-sm"
                />
              ) : (
                <CreditsDisplay
                  credits={credits}
                  className="btn-sm min-h-9 whitespace-nowrap px-3 text-xs sm:btn-md sm:px-5 sm:text-sm"
                />
              )}
              <Link
                href="/tell-your-story/step-1"
                className="btn btn-primary btn-sm min-h-9 whitespace-nowrap px-3 text-xs sm:btn-md sm:px-5 sm:text-sm"
              >
                <Plus className="w-4 h-4 sm:w-5 sm:h-5" />
                {tMyStoriesPage('writeNewStory')}
              </Link>
            </div>
          </div>
          <SurveyRewardBanner />
          <MyStoriesTable />
        </div>
      </Show>
    </div>
  );
}
