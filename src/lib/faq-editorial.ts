import { createHash } from 'node:crypto';
import editorial from '@/content/faq/euro-editorial.json';
import {
  DIRECT_PRICES,
  DIRECT_PRINT_EXTRA_CHAPTER_CENTS,
  DIRECT_PRINT_GROUND_CENTS,
  DIRECT_PRINT_PRICES,
  DIRECT_STRIPE_MINIMUM_CENTS,
} from './direct-payments/catalog';
import { normalizeFaqMarkdown } from './faq-search';

type EditorialEntry = { prior: string; title: string; contentMdx: string };
type EditorialSection = { prior: string; defaultLabel: string; description: string };

export const editorialEntries: Record<
  string,
  Record<string, Record<string, EditorialEntry>>
> = editorial.entries;
export const editorialSections: Record<string, EditorialSection> = editorial.sections;

export function editorialDigest(...values: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

export function faqEditorialCopy(entry: EditorialEntry, locale: string) {
  const prices = {
    ebook: DIRECT_PRICES.ebook,
    premium: DIRECT_PRICES.premium_ebook,
    pdf: DIRECT_PRICES.self_print,
    image_pack: DIRECT_PRICES.image_edits,
    text_pack: DIRECT_PRICES.text_edits,
    minimum: DIRECT_STRIPE_MINIMUM_CENTS,
    softcover: DIRECT_PRINT_PRICES.softcover.firstCopy,
    softcover_extra: DIRECT_PRINT_PRICES.softcover.extraCopy,
    hardcover: DIRECT_PRINT_PRICES.hardcover.firstCopy,
    hardcover_extra: DIRECT_PRINT_PRICES.hardcover.extraCopy,
    square: DIRECT_PRINT_PRICES.square.firstCopy,
    square_extra: DIRECT_PRINT_PRICES.square.extraCopy,
    chapter: DIRECT_PRINT_EXTRA_CHAPTER_CENTS,
    ground: DIRECT_PRINT_GROUND_CENTS,
  };
  const links = {
    contact: 'contactUs',
    create: 'tell-your-story',
    history: 'credits-and-payments',
    pricing: 'pricing',
    profile: 'profile',
    signup: 'sign-up',
  };
  const contentMdx = entry.contentMdx.replace(/\{([a-z_]+)\}/g, (_, key: string) => {
    if (Object.hasOwn(prices, key)) {
      const cents = prices[key as keyof typeof prices];
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: 'EUR',
        minimumFractionDigits: cents % 100 ? 2 : 0,
      }).format(cents / 100);
    }
    if (Object.hasOwn(links, key)) return `/${locale}/${links[key as keyof typeof links]}`;
    throw new Error(`Unknown FAQ editorial placeholder: ${key}`);
  });
  return { title: entry.title, contentMdx };
}

// Keep reviewed copy available during publication without masking later editorial updates.
export function presentFaqEntry<
  T extends { faqKey: string; title: string; contentMdx: string; locale: string },
>(entry: T, sectionKey: string): T {
  const copy = editorialEntries[sectionKey]?.[entry.faqKey]?.[entry.locale];
  if (copy && editorialDigest(entry.title, entry.contentMdx) === copy.prior) {
    return { ...entry, ...faqEditorialCopy(copy, entry.locale) };
  }
  return { ...entry, contentMdx: normalizeFaqMarkdown(entry.contentMdx) };
}

export function presentFaqSection<
  T extends { sectionKey: string; defaultLabel: string; description: string | null },
>(section: T): T {
  const copy = editorialSections[section.sectionKey];
  if (!copy || editorialDigest(section.defaultLabel, section.description) !== copy.prior) {
    return section;
  }
  return { ...section, defaultLabel: copy.defaultLabel, description: copy.description };
}
