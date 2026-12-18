import { getLocale, getTranslations } from 'next-intl/server';
import {
  TRUSTPILOT_REVIEW_COUNT,
  TRUSTPILOT_SCORE,
  trustpilotRatingLabelKey,
  trustpilotStarFill,
} from '@/lib/trustpilot/public-rating';
import TrustpilotCollector from './TrustpilotCollector';
import TrustpilotProfileLink from './TrustpilotProfileLink';
import TrustpilotSectionView from './TrustpilotSectionView';
import styles from './TrustpilotCommunitySection.module.css';

function StarBox({ fill, index }: { fill: number; index: number }) {
  const clipId = `trustpilot-star-fill-${index}`;
  return (
    <svg viewBox="0 0 24 24" className={styles.star}>
      <defs>
        <clipPath id={clipId}>
          <rect width={24 * fill} height="24" />
        </clipPath>
      </defs>
      <rect width="24" height="24" rx="2" className={styles.starEmpty} />
      {fill > 0 ? (
        <rect
          width="24"
          height="24"
          rx="2"
          className={styles.starFilled}
          clipPath={fill < 1 ? `url(#${clipId})` : undefined}
        />
      ) : null}
      <path
        fill="#fff"
        d="M12 3.2 14.4 8.4l5.7.5-4.3 3.8 1.3 5.6L12 15.4 7 18.3l1.3-5.6L4 8.9l5.7-.5L12 3.2Z"
      />
    </svg>
  );
}

export default async function TrustpilotCommunitySection({ collector }: { collector: boolean }) {
  const t = await getTranslations('Trustpilot');
  const locale = await getLocale();
  const starFills = [0, 1, 2, 3, 4].map((index) => trustpilotStarFill(TRUSTPILOT_SCORE, index));
  const score = TRUSTPILOT_SCORE.toLocaleString(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });

  return (
    <TrustpilotSectionView className={styles.panel}>
      <h2 className="sr-only" id="trustpilot-community-title">
        {t('footerLink')}
      </h2>
      <div className={styles.summary}>
        <p className={styles.ratingRow}>
          <span className={styles.ratingLabel}>
            {t(trustpilotRatingLabelKey(TRUSTPILOT_SCORE))}
          </span>
          <span className={styles.stars} aria-hidden="true">
            {starFills.map((fill, index) => (
              <StarBox key={index} fill={fill} index={index} />
            ))}
          </span>
        </p>
        <p className={styles.scoreLine}>
          {t('scoreLine', { score, count: TRUSTPILOT_REVIEW_COUNT })}
        </p>
        <TrustpilotProfileLink placement="community" appearance="logo" className={styles.logoLink}>
          {t('readLink')}
        </TrustpilotProfileLink>
      </div>
      <TrustpilotCollector enabled={collector} />
      <p className={styles.prompt}>{t('reviewPrompt')}</p>
    </TrustpilotSectionView>
  );
}
