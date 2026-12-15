'use client';

import { BookOpen, Download, Headphones, Paintbrush, PenLine } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Link } from '@/i18n/routing';
import ChristmasDeliveryNotice from '@/components/ChristmasDeliveryNotice';
import FaqComponent from '@/components/faq/FaqComponent';
import {
  DIRECT_PRICES,
  DIRECT_PRINT_EXTRA_CHAPTER_CENTS,
  DIRECT_PRINT_GROUND_CENTS,
  DIRECT_PRINT_PRICES,
} from '@/lib/direct-payments/catalog';
import { formatEuros } from './checkout-client';

const editOptions = [
  { key: 'image_edits', icon: Paintbrush },
  { key: 'text_edits', icon: PenLine },
] as const;

function PrintPrices({
  formatLabel,
  columns,
  rows,
}: {
  formatLabel: string;
  columns: string[];
  rows: { label: string; amounts: string[] }[];
}) {
  return (
    <>
      <ul className="grid gap-3 sm:grid-cols-2 md:hidden" role="list">
        {rows.map(({ label, amounts }) => (
          <li key={label} className="min-w-0 rounded-xl border border-base-300 bg-base-100 p-4">
            <h3 className="mb-2 font-semibold">{label}</h3>
            <dl className="divide-y divide-base-300 text-sm">
              {amounts.map((amount, index) => (
                <div
                  key={columns[index]}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-1.5"
                >
                  <dt>{columns[index]}</dt>
                  <dd className="whitespace-nowrap text-right font-semibold tabular-nums">
                    {amount}
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>

      <div className="hidden rounded-2xl border border-base-300 bg-base-100 md:block">
        <table className="table table-md table-fixed [&_th]:whitespace-normal [&_td]:whitespace-nowrap">
          <thead>
            <tr className="whitespace-normal">
              <th scope="col">{formatLabel}</th>
              {columns.map((label) => (
                <th key={label} scope="col" className="text-right">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ label, amounts }) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {amounts.map((amount, index) => (
                  <td key={columns[index]} className="whitespace-nowrap text-right tabular-nums">
                    {amount}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default function DirectPricing() {
  const t = useTranslations('DirectPayments');
  const tFaq = useTranslations('Faq');
  const locale = useLocale();
  const euros = (cents: number) => formatEuros(cents, locale);

  return (
    <div className="mx-auto max-w-5xl space-y-12 px-4 py-10 sm:px-6 sm:py-14">
      <header className="mx-auto max-w-2xl space-y-4 text-center">
        <h1 className="text-4xl font-bold text-primary sm:text-5xl">{t('pricing.title')}</h1>
        <p className="text-base sm:text-lg">{t('pricing.subtitle')}</p>
        <Link href="/tell-your-story/step-1" className="btn btn-primary">
          {t('pricing.create')}
        </Link>
      </header>

      <section className="grid gap-4 sm:grid-cols-2" aria-label={t('pricing.ebookOnly')}>
        {(['ebook', 'premium_ebook'] as const).map((key) => (
          <div
            className="space-y-3 rounded-2xl border border-base-300 bg-base-100 p-5 sm:p-6"
            key={key}
          >
            <BookOpen className="text-primary" size={26} aria-hidden="true" />
            <h2 className="text-xl font-semibold">{t(`pricing.${key}.title`)}</h2>
            {key === 'ebook' ? (
              <>
                <strong className="block rounded-lg bg-primary/10 px-3 py-2 text-lg leading-snug text-balance text-primary">
                  {t('pricing.ebook.firstFree')}
                </strong>
                <p className="font-medium text-balance">
                  {t.rich('pricing.ebook.afterFirst', {
                    price: euros(DIRECT_PRICES.ebook),
                    strong: (amount) => <strong className="font-bold">{amount}</strong>,
                  })}
                </p>
              </>
            ) : (
              <p className="text-2xl font-bold">{euros(DIRECT_PRICES[key])}</p>
            )}
            <p>{t(`pricing.${key}.description`)}</p>
            {key === 'premium_ebook' && (
              <p className="text-sm text-base-content/75">{t('pricing.premiumAvailability')}</p>
            )}
          </div>
        ))}
      </section>

      <section aria-labelledby="print-prices" className="space-y-4">
        <h2 id="print-prices" className="text-2xl font-bold">
          {t('pricing.print')}
        </h2>
        <ChristmasDeliveryNotice />
        <p className="text-sm">{t('pricing.printShipping')}</p>
        <PrintPrices
          formatLabel={t('pricing.format')}
          columns={[t('pricing.firstCopy'), t('pricing.extraCopy')]}
          rows={Object.entries(DIRECT_PRINT_PRICES).map(([format, price]) => ({
            label: t(`pricing.${format}`),
            amounts: [euros(price.firstCopy), euros(price.extraCopy)],
          }))}
        />
        <p className="text-sm">
          {t('pricing.extraChapters', { price: euros(DIRECT_PRINT_EXTRA_CHAPTER_CENTS) })}
        </p>
        <p className="text-sm">
          {t.rich('pricing.ground', {
            price: euros(DIRECT_PRINT_GROUND_CENTS),
            strong: (amount) => <strong className="font-bold">{amount}</strong>,
          })}
        </p>
        <div className="space-y-2 rounded-xl border border-base-300 bg-base-100 p-4">
          <h3 className="flex items-center gap-2 font-semibold">
            <Download aria-hidden="true" size={18} /> {t('pricing.self_print.title')}
          </h3>
          <p className="font-bold">{euros(DIRECT_PRICES.self_print)}</p>
          <p className="text-sm">{t('pricing.self_print.description')}</p>
        </div>
      </section>

      <section aria-labelledby="audio-prices" className="space-y-3">
        <h2 id="audio-prices" className="flex items-center gap-2 text-2xl font-bold">
          <Headphones aria-hidden="true" size={22} /> {t('pricing.audiobook.title')}
        </h2>
        <p className="text-xl font-bold">{euros(DIRECT_PRICES.audiobook)}</p>
        <p>{t('pricing.audiobook.description')}</p>
      </section>

      <section aria-labelledby="editing-prices" className="space-y-4">
        <h2 id="editing-prices" className="text-2xl font-bold">
          {t('pricing.editing')}
        </h2>
        <p className="font-semibold">{t('pricing.manualEdits')}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {editOptions.map(({ key, icon: Icon }) => (
            <div className="space-y-2 rounded-xl border border-base-300 bg-base-100 p-4" key={key}>
              <h3 className="flex items-center gap-2 font-semibold">
                <Icon aria-hidden="true" size={18} /> {t(`pricing.${key}.title`)}
              </h3>
              <p className="font-bold">{euros(DIRECT_PRICES[key])}</p>
              <p className="text-sm">{t(`pricing.${key}.description`)}</p>
            </div>
          ))}
        </div>
      </section>

      <FaqComponent
        initialSection="credits-pricing-and-payments"
        searchPlaceholder={tFaq('searchPlaceholder')}
        allSectionsLabel={tFaq('allSections')}
        noResultsMessage={tFaq('noResults')}
        loadingMessage={tFaq('loading')}
        errorMessage={tFaq('error')}
      />
    </div>
  );
}
