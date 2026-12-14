import { render, screen } from '@testing-library/react';
import LandingPageTemplate from '@/components/landing-pages/LandingPageTemplate';
import { euroCopy } from '@/lib/direct-content';
import spanish from '@/messages/es-ES/LandingPages.json';
import portuguese from '@/messages/pt-PT/LandingPages.json';
import LandingPageRoute from './page';

jest.mock('next-intl/server', () => ({
  getTranslations: async ({ locale }: { locale: string }) => {
    const bundle = locale === 'pt-PT' ? portuguese : spanish;
    const pricingCta =
      process.env.DIRECT_PAYMENTS_ENABLED === 'true'
        ? euroCopy(locale).prices
        : bundle.LandingPages.pricing.cta;
    return (key: string) => (key === 'pricing.cta' ? pricingCta : key);
  },
  setRequestLocale: jest.fn(),
}));
jest.mock('@/i18n/routing', () => ({
  routing: { locales: ['pt-PT', 'es-ES'] },
}));
jest.mock('@/hooks/useHomepageTheme', () => ({
  LandingPageIntentEntry: () => null,
}));
jest.mock('@/components/landing-pages/LandingPageTemplate', () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));
jest.mock('@/components/landing-pages/LandingAnalytics', () => () => null);
jest.mock('@/components/landing-pages/LandingCreationLink', () => () => null);
jest.mock('@/components/landing-pages/LandingPageBookShowcase', () => () => null);
jest.mock('@/components/landing-pages/LandingPageFloatingNavigation', () => () => null);

const originalFlag = process.env.DIRECT_PAYMENTS_ENABLED;

afterEach(() => {
  if (originalFlag === undefined) delete process.env.DIRECT_PAYMENTS_ENABLED;
  else process.env.DIRECT_PAYMENTS_ENABLED = originalFlag;
  jest.clearAllMocks();
});

describe.each([
  {
    locale: 'pt-PT',
    slug: 'prendas-de-natal-para-criancas',
    free: 'O seu primeiro e-book standard é grátis',
    optional: 'O audiolivro e o PDF para impressão são opcionais',
    question: 'Posso oferecer o livro impresso?',
    delivery: 'entrega normal em Portugal',
  },
  {
    locale: 'es-ES',
    slug: 'regalos-de-navidad-y-reyes-para-ninos',
    free: 'Tu primer e-book estándar es gratis',
    optional: 'El audiolibro y el PDF para imprimir son opcionales',
    question: '¿Puedo regalar el libro impreso?',
    delivery: 'envío estándar a España',
  },
])('$locale Christmas landing pricing', ({ locale, slug, free, optional, question, delivery }) => {
  async function renderPage(directPaymentsEnabled: boolean) {
    process.env.DIRECT_PAYMENTS_ENABLED = String(directPaymentsEnabled);
    render(await LandingPageRoute({ params: Promise.resolve({ locale, slug }) }));
    const [{ page }] = jest.mocked(LandingPageTemplate).mock.calls[0];
    const { default: ActualLandingPageTemplate } = jest.requireActual<
      typeof import('@/components/landing-pages/LandingPageTemplate')
    >('@/components/landing-pages/LandingPageTemplate');
    const { container } = render(await ActualLandingPageTemplate({ page }));
    const script = container.querySelector('script[type="application/ld+json"]');
    expect(script).not.toBeNull();
    const structuredData: Array<{
      '@type': string;
      mainEntity?: Array<{ name: string; acceptedAnswer: { text: string } }>;
    }> = JSON.parse(script?.textContent ?? '');
    const answer = structuredData
      .find((entry) => entry['@type'] === 'FAQPage')
      ?.mainEntity?.find((item) => item.name === question)?.acceptedAnswer.text;
    expect(typeof answer).toBe('string');
    const printedBookFaq = screen.getByText(question).closest('details');
    expect(printedBookFaq?.querySelector('p')?.textContent).toBe(answer);
    return { container, answer: answer ?? '', script };
  }

  it('shows the catalogue prices and the same print answer in the FAQ and JSON-LD', async () => {
    const { container, answer, script } = await renderPage(true);

    expect(container).toHaveTextContent(free);
    expect(container).toHaveTextContent(optional);
    expect(container).toHaveTextContent(/0\s€.*5\s€.*27\s€/);
    expect(answer).toContain(delivery);
    expect(answer).toMatch(/27\s€/);
    expect(answer).toMatch(/5\s€/);
    expect(container).not.toHaveTextContent(/créditos|25\s€|22,50/);
    expect(script).not.toHaveTextContent(/créditos|25\s€|22,50/);
  });

  it('keeps the previous example and matching FAQ when direct payments are off', async () => {
    const { container, answer } = await renderPage(false);

    expect(container).toHaveTextContent(/5 créditos de (boas-vindas|bienvenida)/);
    expect(container).toHaveTextContent(/22,50\s€/);
    expect(answer).toMatch(/27 créditos.+25\s€/);
  });
});
