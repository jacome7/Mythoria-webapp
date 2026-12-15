import { render, screen } from '@testing-library/react';
import PrivacyPolicyPage from './page';

jest.mock('@/lib/static-page-metadata', () => ({ buildStaticPageMetadata: jest.fn() }));

jest.mock('next-intl/server', () => ({
  setRequestLocale: jest.fn(),
  getTranslations: async ({ locale }: { locale: string }) => {
    const messages = (await import(`../../../messages/${locale}/PrivacyPolicy.json`)).default
      .PrivacyPolicy;
    return (key: string) =>
      key
        .split('.')
        .reduce((value: unknown, part) => (value as Record<string, unknown>)[part], messages);
  },
}));

test.each(['en-US', 'pt-PT', 'es-ES', 'fr-FR', 'de-DE'])(
  'renders Trustpilot privacy disclosures and external privacy link in %s',
  async (locale) => {
    const { PrivacyPolicy: messages } = (
      await import(`../../../messages/${locale}/PrivacyPolicy.json`)
    ).default;
    render(await PrivacyPolicyPage({ params: Promise.resolve({ locale }) }));
    expect(
      screen.getByText(messages.section4.table.rows.trustpilot.legalBasis),
    ).toBeInTheDocument();
    expect(screen.getByText(messages.section5.trustpilot.description)).toBeInTheDocument();
    expect(screen.getByText(messages.section5.trustpilot.publication)).toBeInTheDocument();
    expect(screen.getByText(messages.section11.trustpilot)).toBeInTheDocument();
    expect(screen.getByText(messages.section7.trustpilot.description)).toBeInTheDocument();
    expect(screen.getByText(messages.section8.table.rows.trustpilot.retention)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: messages.section5.trustpilot.privacyLink }),
    ).toHaveAttribute(
      'href',
      'https://corporate.trustpilot.com/legal/for-reviewers/privacy-policy-end-user',
    );
  },
);
