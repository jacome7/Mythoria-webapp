'use client';

import ThemedArtwork from '@/components/ThemedArtwork';
import RegistrationLink from '@/components/RegistrationLink';
import { useLocale, useTranslations } from 'next-intl';
import styles from './HomepageCta.module.css';
import { homepageAsset } from '@/constants/homepageAssets';

export default function HomepageCta() {
  const locale = useLocale();
  const t = useTranslations('HomePage.cta');

  return (
    <section className="my-16">
      <div className={styles.card}>
        <ThemedArtwork
          src={homepageAsset('cta_decor_left.webp')}
          alt=""
          width={256}
          height={275}
          sizes="130px"
          className={styles.leaf}
          aria-hidden="true"
        />
        <ThemedArtwork
          src={homepageAsset('cta_decor_right.webp')}
          alt=""
          width={256}
          height={316}
          sizes="150px"
          className={styles.mushroom}
          aria-hidden="true"
        />
        <ThemedArtwork
          src={homepageAsset('sparkle_c.webp')}
          alt=""
          width={128}
          height={127}
          sizes="34px"
          className={styles.starLeft}
          aria-hidden="true"
        />
        <ThemedArtwork
          src={homepageAsset('sparkle_b.webp')}
          alt=""
          width={128}
          height={136}
          sizes="32px"
          className={styles.starRight}
          aria-hidden="true"
        />
        <div className={styles.content}>
          <h3 className="font-display text-3xl font-bold leading-tight text-[color:var(--pc-navy)]">
            {t('title')}
          </h3>
          <p className="mx-auto mt-4 max-w-3xl text-base leading-relaxed text-base-content/80 sm:text-lg">
            {t('subtitle')}
          </p>
          <RegistrationLink href={`/${locale}/sign-up`} className={styles.ctaButton}>
            {t('button')}
          </RegistrationLink>
        </div>
      </div>
    </section>
  );
}
