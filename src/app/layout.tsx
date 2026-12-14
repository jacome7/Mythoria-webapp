import type { Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { enUS, ptPT, esES, frFR, deDE } from '@clerk/localizations';
import GoogleAnalytics from '../components/GoogleAnalytics';
import AnalyticsProvider from '../components/AnalyticsProvider';
import OpenAIAdsPixel from '../components/OpenAIAdsPixel';
import { Suspense } from 'react';
import { headers } from 'next/headers';
import { SUPPORTED_LOCALES } from '@/config/locales';
import { getIntentContext } from '@/app/i/actions';
import { resolveWebsiteTheme } from '@/constants/websiteTheme';
import { HomepageThemeProvider } from '@/hooks/useHomepageTheme';
import {
  analyticsPrivacyPaused,
  getProductionBrowserId,
  getAnalyticsFrameConfig,
} from '@/lib/analytics/destinations';
import './globals.css';

// Base metadata for non-localized routes only
export const metadata: Metadata = {
  title: 'Mythoria',
  description: 'Personalized Books Creator',
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Get the pathname from headers to determine locale
  const [headersList, initialIntentContext] = await Promise.all([headers(), getIntentContext()]);
  const pathname = headersList.get('x-pathname') || '';

  // Extract locale from pathname (e.g., /en-US/sign-in -> en-US)
  const localeMatch = pathname.match(/^\/([a-z]{2}-[A-Z]{2})/);
  let locale = headersList.get('x-next-intl-locale') || localeMatch?.[1] || 'en-US';
  if (!SUPPORTED_LOCALES.includes(locale)) {
    locale = SUPPORTED_LOCALES[0] || 'en-US';
  }

  // Select appropriate Clerk localization
  const getClerkLocalization = (loc: string) => {
    switch (loc) {
      case 'pt-PT':
        return ptPT;
      case 'es-ES':
        return esES;
      case 'fr-FR':
        return frFR;
      case 'de-DE':
        return deDE;
      case 'en-US':
      default:
        return enUS;
    }
  };

  const defaults = getClerkLocalization(locale);
  const { SignUpPage: authCopy } = (await import(`../messages/${locale}/SignUpPage.json`)).default;
  const clerkLocalization = {
    ...defaults,
    identityPreviewEditButton__emailAddress: authCopy.editEmail,
    signIn: {
      ...defaults.signIn,
      emailCode: { ...defaults.signIn?.emailCode, subtitle: authCopy.verificationCode },
    },
    signUp: {
      ...defaults.signUp,
      emailCode: {
        ...defaults.signUp?.emailCode,
        formSubtitle: authCopy.verificationCode,
        subtitle: authCopy.verificationCode,
      },
    },
  };
  const pauseAnalytics = analyticsPrivacyPaused();

  return (
    <ClerkProvider localization={clerkLocalization} afterSignOutUrl={`/${locale}`}>
      <html
        lang={locale}
        data-theme="autumn"
        data-website-theme={resolveWebsiteTheme(initialIntentContext?.intent)}
      >
        <head>
          {/* PWA Meta Tags */}
          <meta name="application-name" content="Mythoria" />
          <meta name="apple-mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-status-bar-style" content="default" />
          <meta name="apple-mobile-web-app-title" content="Mythoria" />
          <meta name="format-detection" content="telephone=no" />
          <meta name="mobile-web-app-capable" content="yes" />
          <meta name="msapplication-TileColor" content="#014a70" />
          <meta name="msapplication-config" content="/browserconfig.xml" />
          <meta name="msapplication-tap-highlight" content="no" />
          <link rel="apple-touch-icon" href="/icon-192.png" />
          <link rel="mask-icon" href="/icon-192.png" />
        </head>
        <body
          suppressHydrationWarning={true}
          data-analytics-privacy-paused={pauseAnalytics || undefined}
          data-ga4-stream={getProductionBrowserId()}
          data-ga4-frame={getAnalyticsFrameConfig()?.frame}
        >
          {!pauseAnalytics && (
            <Suspense fallback={null}>
              <GoogleAnalytics />
              <OpenAIAdsPixel />
            </Suspense>
          )}
          <div className="flex flex-col min-h-screen">
            <AnalyticsProvider>
              <HomepageThemeProvider initialIntentContext={initialIntentContext}>
                <main className="flex-grow">{children}</main>
              </HomepageThemeProvider>
            </AnalyticsProvider>
          </div>
        </body>
      </html>
    </ClerkProvider>
  );
}
