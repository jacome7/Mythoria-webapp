'use client';

import { useEffect, useRef, useState } from 'react';
import { beginAuthEntry } from '@/lib/analytics/auth-entry-client';
import { getStoredConsent } from '@/lib/consent';
import { SignIn } from '@clerk/nextjs';
import { useSearchParams } from 'next/navigation';
import Image from 'next/image';
import ThemedArtwork from '@/components/ThemedArtwork';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  AUTH_ENTRY_PARAM,
  buildAuthEntryPath,
  buildAuthReturnPath,
  getSignupHandoffParam,
  SIGNUP_HANDOFF_PARAM,
  withAuthReference,
} from '@/lib/auth-return';

interface SignInClientProps {
  locale: string;
}

const featureIcons = {
  unlimited: '/Papercut_icons/sparkles.webp',
  library: '/Papercut_icons/openBook.webp',
  customize: '/Papercut_icons/Color_pallete.webp',
} as const;

function withoutLeadingEmoji(text: string) {
  const firstSpace = text.indexOf(' ');
  return firstSpace > 0 && firstSpace <= 4 ? text.slice(firstSpace + 1) : text;
}

function FeatureRow({ icon, text }: { icon: string; text: string }) {
  return (
    <p className="flex items-center justify-center gap-2">
      <ThemedArtwork
        src={icon}
        alt=""
        width={24}
        height={24}
        aria-hidden="true"
        className="size-6 shrink-0 object-contain"
      />
      <span>{withoutLeadingEmoji(text)}</span>
    </p>
  );
}

export default function SignInClient({ locale }: SignInClientProps) {
  const tSignInPage = useTranslations('SignInPage');
  const search = useSearchParams();
  const safeRedirect = search
    ? buildAuthReturnPath(search, `/${locale}/my-stories`)
    : `/${locale}/my-stories`;
  const supplied = getSignupHandoffParam(search?.get(AUTH_ENTRY_PARAM));
  const pending = useRef<Promise<string | undefined> | undefined>(undefined);
  const [recovered, setRecovered] = useState<string>();
  useEffect(() => {
    if (supplied || getStoredConsent()?.state.analytics_storage !== 'granted') return;
    let active = true;
    pending.current ??= beginAuthEntry('prepare');
    void pending.current.then((reference) => {
      if (active) setRecovered(reference);
    });
    return () => {
      active = false;
    };
  }, [supplied]);
  const authReference = supplied ?? recovered;
  const signUpUrl = withAuthReference(
    buildAuthEntryPath(locale, 'sign-up', safeRedirect),
    AUTH_ENTRY_PARAM,
    authReference,
  );
  const completedSignIn = withAuthReference(safeRedirect, AUTH_ENTRY_PARAM, authReference);
  const completedSignUp = withAuthReference(safeRedirect, SIGNUP_HANDOFF_PARAM, authReference);
  return (
    <div className="min-h-screen bg-gradient-to-br from-orange-50 to-amber-50 flex">
      {/* Left side - Logo and branding (only on desktop) */}
      <div className="hidden lg:flex lg:w-1/2 items-center justify-center p-12">
        <div className="text-center space-y-8">
          <div className="flex justify-center">
            <Image
              src="/images/logo/papercut.jpg"
              alt="Mythoria Logo"
              width={256}
              height={256}
              className="drop-shadow-lg"
            />
          </div>
          <div className="space-y-4">
            <h1 className="text-4xl font-bold text-gray-800">{tSignInPage('title')}</h1>
            <p className="text-lg text-gray-600 max-w-md mx-auto">{tSignInPage('subtitle')}</p>
            <p className="text-lg text-gray-600 max-w-md mx-auto">
              {tSignInPage('firstTimeText')}{' '}
              <Link href={signUpUrl} className="font-medium underline text-primary">
                {tSignInPage('createAccountLink')}
              </Link>{' '}
              {tSignInPage('createAccountText')}
            </p>
          </div>
          <div className="space-y-2 text-sm text-gray-500">
            <FeatureRow icon={featureIcons.unlimited} text={tSignInPage('features.unlimited')} />
            <FeatureRow icon={featureIcons.library} text={tSignInPage('features.library')} />
            <FeatureRow icon={featureIcons.customize} text={tSignInPage('features.customize')} />
          </div>
        </div>
      </div>

      {/* Right side - Sign-in form */}
      <div className="w-full lg:w-1/2 flex items-center justify-center p-2 sm:p-4 lg:p-8">
        <div className="w-full max-w-md">
          <div className="bg-white rounded-2xl shadow-2xl p-2 sm:p-4 lg:p-8 border border-orange-100">
            <div className="lg:hidden flex justify-center mb-6">
              <Image src="/images/logo/papercut.jpg" alt="Mythoria Logo" width={128} height={128} />
            </div>

            {/* Mobile-only first-time user message */}
            <div className="lg:hidden text-center mb-6 p-4 bg-orange-50 rounded-lg border border-orange-100">
              <p className="text-sm text-gray-600 mb-3">
                {tSignInPage('firstTimeText')}
                <br />
                <Link href={signUpUrl} className="font-medium underline text-primary">
                  {tSignInPage('createAccountLink')}
                </Link>{' '}
                {tSignInPage('createAccountText')}
              </p>
              <Link href={signUpUrl} className="btn btn-sm btn-outline btn-primary">
                {tSignInPage('createAccountLink')}
              </Link>
            </div>

            <div className="text-center mb-8">
              <h2 className="text-2xl font-bold text-gray-800 mb-2">{tSignInPage('pageTitle')}</h2>
              <p className="text-gray-600 whitespace-pre-line">{tSignInPage('pageSubtitle')}</p>
            </div>
            <SignIn
              routing="hash"
              signUpUrl={signUpUrl}
              forceRedirectUrl={completedSignIn}
              signUpForceRedirectUrl={completedSignUp}
              fallbackRedirectUrl={`/${locale}/my-stories`}
              appearance={{
                elements: {
                  formButtonPrimary:
                    'bg-orange-600 hover:bg-orange-700 text-sm normal-case font-medium',
                  card: 'bg-transparent shadow-none',
                  headerTitle: 'hidden',
                  headerSubtitle: 'hidden',
                  socialButtonsBlockButton:
                    'bg-white border-2 border-gray-200 hover:bg-gray-50 text-gray-700 font-medium',
                  socialButtonsBlockButtonText: 'font-medium',
                  formFieldInput:
                    'border-2 border-gray-200 focus:border-orange-500 focus:ring-orange-500',
                  footerActionLink: 'text-orange-600 hover:text-orange-700',
                  dividerLine: 'bg-gray-200',
                  dividerText: 'text-gray-500',
                },
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
