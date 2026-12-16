import { getTranslations } from 'next-intl/server';
import TrustpilotCollector from './TrustpilotCollector';
import TrustpilotProfileLink from './TrustpilotProfileLink';
import TrustpilotSectionView from './TrustpilotSectionView';

export default async function TrustpilotCommunitySection({ collector }: { collector: boolean }) {
  const t = await getTranslations('Trustpilot');
  return (
    <TrustpilotSectionView className="mx-auto flex flex-col items-center text-center">
      <h2 className="sr-only" id="trustpilot-community-title">
        {t('footerLink')}
      </h2>
      <TrustpilotCollector enabled={collector} />
      <TrustpilotProfileLink
        placement="community"
        className="link link-primary inline-flex min-h-11 items-center text-sm font-medium underline-offset-4"
      >
        {t('readLink')}
      </TrustpilotProfileLink>
    </TrustpilotSectionView>
  );
}
