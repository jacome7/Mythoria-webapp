'use client';

import ManageCookiesButton from '@/components/ManageCookiesButton';
import Image from 'next/image';
import ThemedArtwork from '@/components/ThemedArtwork';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import styles from './Footer.module.css';
import { homepageAsset } from '@/constants/homepageAssets';
import TrustpilotProfileLink from './trustpilot/TrustpilotProfileLink';

const socialLinks = [
  {
    href: 'https://www.facebook.com/MythoriaOfficial',
    label: 'Mythoria on Facebook',
    icon: homepageAsset('facebook_icon.webp'),
    width: 160,
    height: 159,
  },
  {
    href: 'https://www.instagram.com/mythoria_books/',
    label: 'Mythoria on Instagram',
    icon: homepageAsset('instagram_icon.webp'),
    width: 160,
    height: 157,
  },
  {
    href: 'https://linkedin.com/company/mythoria',
    label: 'Mythoria on LinkedIn',
    icon: homepageAsset('linkedin_icon.webp'),
    width: 160,
    height: 155,
  },
] as const;

const Footer = () => {
  const currentYear = new Date().getFullYear();
  const tCommonFooter = useTranslations('Footer');
  const tTrustpilot = useTranslations('Trustpilot');
  const locale = useLocale();
  const pathname = usePathname() ?? '';

  // Keep the creation steps focused while retaining the footer on the entry page.
  if (/^\/(?:[^/]+\/)?tell-your-story\/step-[1-5]\/?$/.test(pathname)) {
    return null;
  }

  const isStoryReader = /^\/(?:[^/]+\/)?(?:stories\/read|p)\/[^/]+(?:\/chapter\/[^/]+)?\/?$/.test(
    pathname,
  );

  return (
    <footer className={isStoryReader ? `${styles.footer} hidden md:block` : styles.footer}>
      <ThemedArtwork
        src={homepageAsset('footer.webp')}
        alt=""
        width={1920}
        height={373}
        sizes="100vw"
        loading="eager"
        className={styles.backdrop}
        aria-hidden="true"
      />
      <div className={styles.content}>
        <div className={styles.socialRow}>
          {socialLinks.map((social) => (
            <a
              key={social.label}
              href={social.href}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.socialLink}
              aria-label={social.label}
              title={social.label}
            >
              <Image
                src={social.icon}
                alt=""
                width={social.width}
                height={social.height}
                sizes="52px"
                className={styles.socialIcon}
              />
            </a>
          ))}
        </div>

        <nav className={styles.primaryNav} aria-label="Footer">
          <Link href={`/${locale}/pricing`} className={styles.primaryLink}>
            {tCommonFooter('pricingServices')}
          </Link>
          <span className={styles.separator} aria-hidden="true">
            |
          </span>
          <Link href={`/${locale}/aboutUs`} className={styles.primaryLink}>
            {tCommonFooter('aboutUs')}
          </Link>
          <span className={styles.separator} aria-hidden="true">
            |
          </span>
          <Link href={`/${locale}/contactUs`} className={styles.primaryLink}>
            {tCommonFooter('contactUs')}
          </Link>
          <span className={styles.separator} aria-hidden="true">
            |
          </span>
          <Link href={`/${locale}/blog`} className={styles.primaryLink}>
            {tCommonFooter('blog')}
          </Link>
          <span className={styles.separator} aria-hidden="true">
            |
          </span>
          <TrustpilotProfileLink placement="footer" className={styles.primaryLink}>
            {tTrustpilot('footerLink')}
          </TrustpilotProfileLink>
        </nav>

        <div className={styles.divider} aria-hidden="true">
          <span />
        </div>

        <div className={styles.legal}>
          <span>
            &copy; {currentYear} {tCommonFooter('copyright')}
          </span>
          <span className={styles.legalSeparator} aria-hidden="true">
            |
          </span>
          <Link href={`/${locale}/privacy-policy`} className={styles.legalLink}>
            {tCommonFooter('privacyPolicy')}
          </Link>
          <span className={styles.legalSeparator} aria-hidden="true">
            |
          </span>
          <Link href={`/${locale}/termsAndConditions`} className={styles.legalLink}>
            {tCommonFooter('termsConditions')}
          </Link>
          <span className={styles.legalSeparator} aria-hidden="true">
            |
          </span>
          <ManageCookiesButton className={styles.legalLink} />
        </div>
      </div>
    </footer>
  );
};

export default Footer;
