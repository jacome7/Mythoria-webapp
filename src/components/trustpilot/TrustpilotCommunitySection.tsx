import Image from 'next/image';
import { getTranslations } from 'next-intl/server';
import TrustpilotCollector from './TrustpilotCollector';
import TrustpilotProfileLink from './TrustpilotProfileLink';
import TrustpilotSectionView from './TrustpilotSectionView';
import styles from './TrustpilotCommunitySection.module.css';

export default async function TrustpilotCommunitySection({
  established,
  collector,
}: {
  established: boolean;
  collector: boolean;
}) {
  const t = await getTranslations('Trustpilot');

  const readers = (
    <div className={styles.page}>
      <Image
        src="/Papercut_icons/fa-book-open-papercut.webp"
        width={174}
        height={137}
        sizes="66px"
        alt=""
        className={`${styles.artwork} ${styles.bookArtwork}`}
      />
      {established && (
        <>
          <p className={styles.intro}>{t('establishedBody')}</p>
          <TrustpilotProfileLink placement="community" className={styles.primaryLink}>
            {t('readLink')}
          </TrustpilotProfileLink>
        </>
      )}
      <div className={established ? styles.faqAfterIntro : undefined}>
        <h3 className={styles.pageTitle}>{t('faqTitle')}</h3>
        <p className={styles.body}>{t('faqBody')}</p>
        {!established && (
          <TrustpilotProfileLink placement="community" className={styles.textLink}>
            {t('profileLink')}
          </TrustpilotProfileLink>
        )}
      </div>
    </div>
  );

  const authors = (
    <div className={styles.page}>
      <Image
        src="/Papercut_icons/PaperAndPencil.webp"
        width={256}
        height={282}
        sizes="66px"
        alt=""
        className={`${styles.artwork} ${styles.pencilArtwork}`}
      />
      <h3 className={styles.pageTitle}>{t('earlyQuestion')}</h3>
      <p className={styles.body}>{t(established ? 'establishedInvite' : 'earlyBody')}</p>
      {collector && <TrustpilotCollector />}
    </div>
  );

  return (
    <TrustpilotSectionView className={styles.section}>
      <h2 id="trustpilot-community-title" className={styles.title}>
        {t(established ? 'establishedTitle' : 'earlyTitle')}
      </h2>
      <div className={styles.spread}>
        {established ? (
          <>
            {readers}
            {authors}
          </>
        ) : (
          <>
            {authors}
            {readers}
          </>
        )}
      </div>
    </TrustpilotSectionView>
  );
}
