import { DIRECT_PRICES } from './direct-payments/catalog';
import en from '@/messages/en-US/EuroPayments.json';
import pt from '@/messages/pt-PT/EuroPayments.json';
import es from '@/messages/es-ES/EuroPayments.json';
import fr from '@/messages/fr-FR/EuroPayments.json';
import de from '@/messages/de-DE/EuroPayments.json';

export const euroCopy = (locale: string) =>
  ({ 'en-US': en, 'pt-PT': pt, 'es-ES': es, 'fr-FR': fr, 'de-DE': de })[locale] ?? en;

export function directTerms(html: string, locale: string) {
  const c = euroCopy(locale);
  // Keep the accepted historic version available for the notice period and archived receipts.
  return html
    .replace(/<li>\s*<strong>Cr[eé]dito?s?<\/strong>[\s\S]*?<\/li>/i, '')
    .replace(
      /<section id="payments">[\s\S]*?<\/section>/,
      `<section id="payments">
  <h2>6. ${c.title}</h2><p>${c.intro} ${c.wallet}</p>
  <p>${c.edits}</p><p>${c.migration}</p><p>${c.refunds}</p>
  <p><a href="/${locale}/pricing">${c.prices}</a></p></section>`,
    )
    .replace(
      /(<section id="print">\s*<h2>[\s\S]*?<\/h2>)\s*<p>[\s\S]*?<\/p>/,
      `$1<p>${c.shipping}</p>`,
    );
}

type Entry = { title: string; contentMdx: string; faqKey?: string };
export function outdatedPaymentCopy(entry: Entry) {
  return /\b(?:cr[eé]dit(?:o?s?)?|guthaben(?:kauf|käufe)?|kredite?|top[- ]up)\b/i.test(
    entry.title + ' ' + entry.contentMdx,
  );
}
export function directFaqEntries<T extends Entry>(
  entries: T[],
  key: string,
  locale: string,
  query?: string,
): T[] {
  if (!entries.length) return [];
  const c = euroCopy(locale);
  const prices = `[${c.prices}](/${locale}/pricing)`;
  const receipts = `[${c.receipts}](/${locale}/credits-and-payments)`;
  if (key !== 'credits-pricing-and-payments') {
    const answers: Record<string, string> = {
      'printed-book-delivery-times': c.shipping,
      'create-account-is-it-free-to-start': c.welcome + ' ' + c.noCard,
      'need-credit-card-for-free-book': c.noCard,
      'contact-support': '[support@mythoria.pt](mailto:support@mythoria.pt)',
      'ai-error-or-glitchy-image-credits': c.edits + ' ' + c.refunds,
      'bug-report-rewards': c.bonus,
      'billing-and-credit-packs': c.wallet + ' ' + prices,
      'refund-policy-printed-and-digital': c.refunds + ' ' + receipts,
      'extra-costs-for-edits-and-images': c.edits + ' ' + prices,
      'view-purchase-history-and-receipts': receipts,
      'redeem-voucher-or-promo-code': c.voucher + ' ' + c.wallet,
      'read-stories-offline-pdf':
        c.self_print +
        ' · ' +
        new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(
          DIRECT_PRICES.self_print / 100,
        ) +
        ' · ' +
        prices,
    };
    return entries.flatMap((e) => {
      if (e.faqKey === 'whose-name-goes-on-cover') return [e];
      if (e.faqKey === 'allow-others-to-edit-story')
        return [
          {
            ...e,
            contentMdx:
              e.contentMdx
                .split(/\r?\n\s*\r?\n/)
                .filter((p) => !outdatedPaymentCopy({ contentMdx: p, title: '' }))
                .join('\n\n') +
              '\n\n' +
              c.edits,
          },
        ];
      const answer = answers[e.faqKey ?? ''];
      if (!answer) return outdatedPaymentCopy(e) ? [] : [e];
      return [
        {
          ...e,
          contentMdx: answer,
          title: outdatedPaymentCopy({ title: e.title, contentMdx: '' })
            ? ['billing-and-credit-packs'].includes(e.faqKey ?? '')
              ? c.title
              : e.faqKey === 'need-credit-card-for-free-book'
                ? c.welcome
                : c.edits
            : e.title,
        },
      ];
    });
  }
  const updated = {
    ...entries[0],
    title: c.title,
    contentMdx: [
      c.intro,
      c.welcome,
      c.edits,
      c.wallet,
      c.shipping,
      c.refunds,
      `[${c.prices}](/${locale}/pricing)`,
    ].join('\n\n'),
  };
  return !query ||
    (updated.title + ' ' + updated.contentMdx).toLowerCase().includes(query.toLowerCase())
    ? [updated]
    : [];
}
