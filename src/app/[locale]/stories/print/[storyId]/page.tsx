'use client';

import { useParams } from 'next/navigation';
import RegistrationLink, { SignInLink } from '@/components/RegistrationLink';
import { useLocale, useTranslations } from 'next-intl';
import { Show } from '@clerk/nextjs';
import dynamic from 'next/dynamic';
import { buildAuthEntryPath } from '@/lib/auth-return';

// Lazy load the main content component
const PrintOrderContent = dynamic(() => import('@/components/print-order/PrintOrderContent'));

export default function PrintOrderPage() {
  const params = useParams<{ storyId?: string }>();
  const storyId = (params?.storyId as string | undefined) ?? '';
  const locale = useLocale();
  const tAuth = useTranslations('Auth');

  return (
    <div className="min-h-screen bg-base-100 p-4">
      <Show when="signed-in">
        <PrintOrderContent storyId={storyId} />
      </Show>

      <Show when="signed-out">
        <div className="container mx-auto px-4 py-8">
          <div className="text-center space-y-6">
            <h1 className="text-4xl font-bold">{tAuth('accessRestricted')}</h1>
            <p className="text-lg text-gray-600">{tAuth('needSignIn')}</p>
            <div className="space-x-4">
              <SignInLink
                href={buildAuthEntryPath(locale, 'sign-in', `/${locale}/stories/print/${storyId}`)}
                className="btn btn-primary"
              >
                {tAuth('signIn')}
              </SignInLink>
              <RegistrationLink
                href={buildAuthEntryPath(locale, 'sign-up', `/${locale}/stories/print/${storyId}`)}
                className="btn btn-outline"
              >
                {tAuth('createAccount')}
              </RegistrationLink>
            </div>
          </div>
        </div>
      </Show>
    </div>
  );
}
