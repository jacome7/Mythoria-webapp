/** @jest-environment node */
import { NextRequest } from 'next/server';
import { faqEntries } from '@/db/schema';
import { GET } from './route';
import { GET as getSingleFaq } from './[id]/route';

const mockSelect = jest.fn();
jest.mock('@/db', () => ({ db: { select: (...args: unknown[]) => mockSelect(...args) } }));
jest.mock('@/db/services', () => jest.requireActual('@/db/services/faq'));
jest.mock('unified', () => ({
  unified: () => {
    const processor = {
      use: () => processor,
      process: async (markdown: string) => markdown,
    };
    return processor;
  },
}));
jest.mock('remark-parse', () => ({}));
jest.mock('remark-gfm', () => ({}));
jest.mock('remark-rehype', () => ({}));
jest.mock('rehype-slug', () => ({}));
jest.mock('rehype-autolink-headings', () => ({}));
jest.mock('rehype-stringify', () => ({}));

const section = {
  id: 'existing-section',
  sectionKey: 'credits-pricing-and-payments',
  defaultLabel: 'Credits, Pricing & Payments',
  description: 'How credits work, pricing logic, payment methods, refunds and failed generations',
};
const migration = {
  id: 'e7d74ef6-dead-4bdb-a613-573bbbef4fd2',
  faqKey: 'credits-why-credits',
  locale: 'de-DE',
  sectionId: section.id,
  title: 'Was ist mit meinem Guthaben passiert?',
  contentMdx: 'Dein früheres Guthaben wurde in Euro umgerechnet.',
};
const receipt = {
  id: '129c8382-9dcf-43dd-9c34-6aac80223d25',
  faqKey: 'view-purchase-history-and-receipts',
  locale: 'de-DE',
  sectionId: section.id,
  title: 'Wo finde ich meine Rechnungen?',
  contentMdx: '[Verlauf](/de-DE/credits-and-payments)',
};

beforeEach(() => {
  mockSelect.mockImplementation((projection) => ({
    from: (table: unknown) =>
      projection
        ? { innerJoin: () => ({ where: async () => [{ entry: receipt, section }] }) }
        : {
            where: () => ({
              orderBy: async () => (table === faqEntries ? [migration, receipt] : [section]),
            }),
          },
  }));
});

it('lists distinct entries and finds the migration even when the visible answer uses a synonym', async () => {
  const url = 'http://localhost/api/faq?locale=de-DE&section=credits-pricing-and-payments';
  const listing = await GET(new NextRequest(url));
  expect((await listing.json()).sections[0]).toMatchObject({
    defaultLabel: 'Balance and payments',
    entries: [migration, receipt],
  });

  const search = await GET(new NextRequest(url + '&q=Kredite'));
  expect(await search.json()).toMatchObject({ results: [migration] });
});

it('keeps the original question behind its own deep link and rejects malformed IDs', async () => {
  const request = new NextRequest('http://localhost/api/faq/' + receipt.id + '?locale=de-DE');
  const single = await getSingleFaq(request, { params: Promise.resolve({ id: receipt.id }) });
  expect(single.status).toBe(200);
  expect(await single.json()).toMatchObject({ entry: receipt });

  const malformed = await getSingleFaq(request, { params: Promise.resolve({ id: 'bad' }) });
  expect(malformed.status).toBe(404);
});
