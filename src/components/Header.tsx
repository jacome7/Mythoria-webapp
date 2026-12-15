'use client';

import Link from 'next/link';
import { SignInLink } from './RegistrationLink';
import LandingCreationLink from './landing-pages/LandingCreationLink';
import Image from 'next/image';
import ThemedArtwork from '@/components/ThemedArtwork';
import { UserButton, useUser } from '@clerk/nextjs';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import LanguageSwitcher from './LanguageSwitcher';
import { useLocale } from 'next-intl';
import { BookOpen, Feather, Printer, Users, WalletCards } from 'lucide-react';
import { usePrintOrderNavigation } from '@/components/print-order/PrintOrderNavigationProvider';
import { printOrdersPath } from '@/lib/print/order-links';
import styles from './Header.module.css';
import { homepageAsset } from '@/constants/homepageAssets';
import { useDirectPayments } from './direct-payments/DirectPaymentsProvider';

function MobileNavigation({ showPartners }: { showPartners: boolean }) {
  const t = useTranslations('Header');
  const locale = useLocale();
  const panelId = useId();
  const navigationRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !navigationRef.current?.contains(event.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer);
  }, [isOpen]);

  const closeAndRestoreFocus = () => {
    setIsOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={navigationRef}
      className={styles.mobileMenu}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && isOpen) {
          event.preventDefault();
          closeAndRestoreFocus();
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={styles.mobileMenuButton}
        aria-label={t(isOpen ? 'closeMenu' : 'openMenu')}
        aria-controls={panelId}
        aria-expanded={isOpen}
        onClick={() => setIsOpen((open) => !open)}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="h-5 w-5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            d="M4 6h16M4 12h16m-7 6h7"
          />
        </svg>
      </button>
      <ul id={panelId} className={styles.dropdownMenu} hidden={!isOpen}>
        <li>
          <Link
            href={`/${locale}`}
            className={styles.mobileMenuLink}
            onClick={closeAndRestoreFocus}
          >
            {t('navigation.homepage')}
          </Link>
        </li>
        <li>
          <Link
            href={`/${locale}/get-inspired`}
            className={styles.mobileMenuLink}
            onClick={closeAndRestoreFocus}
          >
            {t('navigation.getInspired')}
          </Link>
        </li>
        <li>
          <LandingCreationLink
            onlyOnLanding
            href={`/${locale}/tell-your-story`}
            className={styles.mobileMenuLink}
            onClick={closeAndRestoreFocus}
          >
            {t('navigation.tellYourStory')}
          </LandingCreationLink>
        </li>
        <li>
          <Link
            href={`/${locale}/blog`}
            className={styles.mobileMenuLink}
            onClick={closeAndRestoreFocus}
          >
            {t('navigation.blog')}
          </Link>
        </li>
        <li>
          <Link
            href={`/${locale}/pricing`}
            className={styles.mobileMenuLink}
            onClick={closeAndRestoreFocus}
          >
            {t('navigation.pricing')}
          </Link>
        </li>
        {showPartners && (
          <li>
            <Link
              href={`/${locale}/partners`}
              className={styles.mobileMenuLink}
              onClick={closeAndRestoreFocus}
            >
              {t('navigation.partners')}
            </Link>
          </li>
        )}
      </ul>
    </div>
  );
}

const Header = ({ compactWizard = false }: { compactWizard?: boolean }) => {
  const tCommonHeader = useTranslations('Header');
  const tPrintOrder = useTranslations('PrintOrder');
  const tDirect = useTranslations('DirectPayments');
  const directPayments = useDirectPayments();
  const { hasPrintOrders } = usePrintOrderNavigation();
  const { isLoaded, isSignedIn, user } = useUser();
  const [referralUserId, setReferralUserId] = useState<string | null>(null);
  const userId = user?.id;
  const [isClient, setIsClient] = useState(false);
  const locale = useLocale();

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;
    const controller = new AbortController();
    fetch('/api/referral-portal/access', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!controller.signal.aborted) setReferralUserId(data?.hasAccess === true ? userId : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setReferralUserId(null);
      });
    return () => controller.abort();
  }, [isLoaded, isSignedIn, userId]);

  // This effect is necessary to prevent hydration mismatches with Clerk's auth state
  useEffect(() => {
    setIsClient(true);
  }, []);

  // Prevent hydration mismatch by not rendering auth-dependent content until client-side
  if (!isClient || !isLoaded) {
    return (
      <header className={`${styles.header} ${compactWizard ? styles.compactWizard : ''}`}>
        <div className={styles.headerStart}>
          <MobileNavigation showPartners={false} />
          <div className="flex items-center">
            <Link
              href={`/${locale}`}
              className={styles.logoLink}
              aria-label={tCommonHeader('navigation.homepage')}
              title={tCommonHeader('navigation.homepage')}
            >
              <Image
                src="/images/logo/just_lettering.png"
                alt={tCommonHeader('logoAlt')}
                width={150}
                height={49}
                className={styles.logoImage}
              />
            </Link>
          </div>
        </div>
        <nav className={styles.headerCenter} aria-label="Main">
          <ul className={styles.desktopMenu}>
            <li>
              <Link href={`/${locale}`} className={styles.desktopMenuLink}>
                {tCommonHeader('navigation.homepage')}
              </Link>
            </li>
            <li>
              <Link href={`/${locale}/get-inspired`} className={styles.desktopMenuLink}>
                {tCommonHeader('navigation.getInspired')}
              </Link>
            </li>
            <li>
              <LandingCreationLink
                onlyOnLanding
                href={`/${locale}/tell-your-story`}
                className={styles.desktopMenuLink}
              >
                {tCommonHeader('navigation.tellYourStory')}
              </LandingCreationLink>
            </li>
            <li>
              <Link href={`/${locale}/pricing`} className={styles.desktopMenuLink}>
                {tCommonHeader('navigation.pricing')}
              </Link>
            </li>
          </ul>
        </nav>
        <div className={styles.headerEnd}>
          <div className={styles.languageSlot}>
            <LanguageSwitcher />
          </div>
          <div className={styles.authSlot}>
            <div className={`${styles.authSkeleton} animate-pulse`} />
          </div>
        </div>
      </header>
    );
  }
  return (
    <header className={`${styles.header} ${compactWizard ? styles.compactWizard : ''}`}>
      <div className={styles.headerStart}>
        <MobileNavigation showPartners={true} />
        <div className="flex items-center">
          <Link
            href={`/${locale}`}
            className={styles.logoLink}
            aria-label={tCommonHeader('navigation.homepage')}
            title={tCommonHeader('navigation.homepage')}
          >
            <Image
              src="/images/logo/just_lettering.png"
              alt={tCommonHeader('logoAlt')}
              width={140}
              height={45}
              className={styles.logoImage}
            />
          </Link>
        </div>
      </div>
      <nav className={styles.headerCenter} aria-label="Main">
        <ul className={styles.desktopMenu}>
          <li>
            <Link href={`/${locale}`} className={styles.desktopMenuLink}>
              {tCommonHeader('navigation.homepage')}
            </Link>
          </li>
          <li>
            <Link href={`/${locale}/get-inspired`} className={styles.desktopMenuLink}>
              {tCommonHeader('navigation.getInspired')}
            </Link>
          </li>
          <li>
            <LandingCreationLink
              onlyOnLanding
              href={`/${locale}/tell-your-story`}
              className={styles.desktopMenuLink}
            >
              {tCommonHeader('navigation.tellYourStory')}
            </LandingCreationLink>
          </li>
          <li>
            <Link href={`/${locale}/blog`} className={styles.desktopMenuLink}>
              {tCommonHeader('navigation.blog')}
            </Link>
          </li>
          <li>
            <Link href={`/${locale}/pricing`} className={styles.desktopMenuLink}>
              {tCommonHeader('navigation.pricing')}
            </Link>
          </li>
          <li>
            <Link href={`/${locale}/partners`} className={styles.desktopMenuLink}>
              {tCommonHeader('navigation.partners')}
            </Link>
          </li>
        </ul>
      </nav>

      <div className={styles.headerEnd}>
        <div className={styles.languageSlot}>
          <LanguageSwitcher />
        </div>
        {!isSignedIn ? (
          <div className={styles.authSlot}>
            <SignInLink href={`/${locale}/sign-in`} className={styles.signInButton}>
              <ThemedArtwork
                src={homepageAsset('button.webp')}
                alt=""
                fill
                sizes="(max-width: 389px) 110px, (max-width: 639px) 125px, 152px"
                className={styles.signInButtonImage}
                aria-hidden="true"
              />
              <span className={styles.signInButtonText}>{tCommonHeader('auth.signIn')}</span>
            </SignInLink>
          </div>
        ) : (
          <UserButton userProfileUrl={`/${locale}/profile`} userProfileMode="navigation">
            <UserButton.MenuItems>
              <UserButton.Link
                label={tCommonHeader('navigation.myStories')}
                href={`/${locale}/my-stories`}
                labelIcon={<BookOpen className="w-4 h-4" />}
              />
              <UserButton.Link
                label={tCommonHeader('navigation.myCharacters')}
                href={`/${locale}/my-characters`}
                labelIcon={<Users className="w-4 h-4" />}
              />
              <UserButton.Link
                label={tCommonHeader('navigation.myPersonas')}
                href={`/${locale}/my-personas`}
                labelIcon={<Feather className="w-4 h-4" />}
              />
              <UserButton.Link
                label={
                  directPayments
                    ? tDirect('paymentHistory')
                    : tCommonHeader('navigation.creditsAndPayments')
                }
                href={`/${locale}/credits-and-payments`}
                labelIcon={<WalletCards className="w-4 h-4" />}
              />
              {hasPrintOrders && (
                <UserButton.Link
                  label={tPrintOrder('orders.title')}
                  href={printOrdersPath(locale)}
                  labelIcon={<Printer className="w-4 h-4" />}
                />
              )}
              {referralUserId === userId && (
                <UserButton.Link
                  label={tCommonHeader('navigation.referrals')}
                  href={`/${locale}/referrals`}
                  labelIcon={<Users className="w-4 h-4" />}
                />
              )}
              <UserButton.Action label="manageAccount" />
              <UserButton.Action label="signOut" />
            </UserButton.MenuItems>
          </UserButton>
        )}
      </div>
    </header>
  );
};

export default Header;
