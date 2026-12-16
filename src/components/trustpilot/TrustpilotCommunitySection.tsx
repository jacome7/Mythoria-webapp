import { getTranslations } from 'next-intl/server';
import TrustpilotCollector from './TrustpilotCollector';
import TrustpilotProfileLink from './TrustpilotProfileLink';
import TrustpilotSectionView from './TrustpilotSectionView';
import styles from './TrustpilotCommunitySection.module.css';

export default async function TrustpilotCommunitySection({ collector }: { collector: boolean }) {
  const t = await getTranslations('Trustpilot');
  return (
    <TrustpilotSectionView className={styles.panel}>
      <h2 className="sr-only" id="trustpilot-community-title">
        {t('footerLink')}
      </h2>
      <TrustpilotCollector enabled={collector} />
      <TrustpilotProfileLink placement="community" className={styles.readLink}>
        {t('readLink')}
      </TrustpilotProfileLink>
    </TrustpilotSectionView>
  );
}
