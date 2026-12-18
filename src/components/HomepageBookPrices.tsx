import { ArrowRight, BookOpen, Headphones, Printer } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { DIRECT_PRICES, DIRECT_PRINT_PRICES } from '@/lib/direct-payments/catalog';
import { useTrustpilot } from './trustpilot/TrustpilotConfig';
import TrustpilotProfileLink from './trustpilot/TrustpilotProfileLink';

const formats = [
  { key: 'print', icon: BookOpen, cents: DIRECT_PRINT_PRICES.softcover.firstCopy },
  { key: 'pdf', icon: Printer, cents: DIRECT_PRICES.self_print },
  { key: 'audio', icon: Headphones, cents: DIRECT_PRICES.audiobook },
] as const;

export default function HomepageBookPrices() {
  const t = useTranslations('HomePage.bookPrices');
  const tTrustpilot = useTranslations('Trustpilot');
  const { homepage, established } = useTrustpilot();
  const locale = useLocale();
  const euros = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 0,
  });

  return (
    <section aria-labelledby="book-prices-title" className="mx-auto my-16 max-w-5xl text-center">
      <h2
        id="book-prices-title"
        className="font-display text-3xl font-bold text-balance text-primary sm:text-4xl"
      >
        {t('title')}
      </h2>
      <p className="mx-auto mt-3 max-w-2xl text-lg text-balance">
        {t.rich('intro', {
          mark: (chunks) => (
            <mark className="bg-[#fff3a0] font-bold text-inherit">{chunks}</mark>
          ),
        })}
      </p>
      <ul className="mt-7 grid divide-y divide-primary/15 rounded-2xl border border-primary/15 bg-base-100 px-5 text-left md:grid-cols-3 md:divide-x md:divide-y-0 md:px-0 md:py-6">
        {formats.map(({ key, cents, icon: Icon }) => {
          const price = euros.format(cents / 100);
          return (
            <li key={key} className="py-5 md:px-6 md:py-0">
              <h3 className="flex items-center gap-2 font-semibold text-primary">
                <Icon size={20} aria-hidden="true" className="shrink-0" />
                {t(`${key}.title`)}
              </h3>
              <p className="mt-2 text-2xl font-bold">
                {key === 'print' ? t('from', { price }) : price}
              </p>
              <p className="mt-1 text-sm leading-relaxed">{t(`${key}.description`)}</p>
            </li>
          );
        })}
      </ul>
      {homepage && established && (
        <p className="mx-auto mt-4 max-w-xl text-sm leading-relaxed text-balance">
          {tTrustpilot('pricingIntro')}{' '}
          <TrustpilotProfileLink
            placement="pricing"
            className="font-semibold text-primary underline underline-offset-3 hover:decoration-2"
          >
            {tTrustpilot('readLink')}
          </TrustpilotProfileLink>
        </p>
      )}
      <Link href={`/${locale}/pricing`} className="btn btn-outline btn-primary mt-5">
        {t('allPrices')}
        <ArrowRight size={18} aria-hidden="true" />
      </Link>
    </section>
  );
}
