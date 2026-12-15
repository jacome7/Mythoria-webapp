/** @jest-environment node */
import { editorialEntries, faqEditorialCopy, presentFaqEntry } from './faq-editorial';
import { matchesFaq } from './faq-search';

const pricing = 'credits-pricing-and-payments';

it.each([
  ['en-US', 'credits'],
  ['es-ES', 'CRÉDITOS'],
  ['pt-PT', 'creditos'],
  ['fr-FR', 'crédits'],
  ['de-DE', 'Kredite'],
])(
  'finds the migration answer in %s without matching paths hidden in Markdown',
  (locale, query) => {
    const faqKey = 'credits-why-credits';
    const { title, contentMdx } = faqEditorialCopy(
      editorialEntries[pricing][faqKey][locale],
      locale,
    );
    expect(matchesFaq({ title, contentMdx, faqKey }, query)).toBe(true);
    expect(
      matchesFaq(
        { title: 'Reçu', contentMdx: '[Historique](/fr-FR/credits-and-payments)' },
        'credits',
      ),
    ).toBe(false);
    expect(matchesFaq({ title: 'Reçu', contentMdx: '[Historique](/receipts)' }, 'historique')).toBe(
      true,
    );
  },
);

it('replaces only the known legacy entry and preserves deep-link identity after an editorial edit', () => {
  const entry = {
    id: 'existing-id',
    faqKey: 'credits-expiry',
    locale: 'en-US',
    title: 'Do my credits expire if I do not use them right away?',
    contentMdx:
      'No. Your inspiration runs on its own timeline, and so do we. Mythoria credits do not expire, so you can save them for your next idea whenever you are ready.',
  };
  const presented = presentFaqEntry(entry, pricing);
  expect(presented).toMatchObject({
    id: entry.id,
    title: 'Does my balance or my unused AI editing allowance expire?',
  });
  expect(presentFaqEntry(presented, pricing)).toEqual(presented);
  const updated = { ...entry, title: 'New editorial title', contentMdx: 'First\\n\\nSecond' };
  expect(presentFaqEntry(updated, pricing)).toEqual({
    ...updated,
    contentMdx: 'First\n\nSecond',
  });
});

it('renders catalogue placeholders across every reviewed FAQ translation', () => {
  for (const section of Object.values(editorialEntries)) {
    for (const translations of Object.values(section)) {
      for (const [locale, entry] of Object.entries(translations)) {
        expect(faqEditorialCopy(entry, locale).contentMdx).not.toMatch(/\{[a-z_]+\}/);
      }
    }
  }
});
