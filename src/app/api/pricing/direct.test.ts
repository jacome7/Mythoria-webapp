/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET as list } from './route';
import { GET as services } from './services/route';
import { GET as pdf } from './self-print/route';

jest.mock('@/db/services', () => ({}));
jest.mock('@/lib/auth', () => ({}));
describe('public direct prices', () => {
  const prior = process.env.DIRECT_PAYMENTS_ENABLED;
  beforeAll(() => {
    process.env.DIRECT_PAYMENTS_ENABLED = 'true';
  });
  afterAll(() => {
    if (prior === undefined) delete process.env.DIRECT_PAYMENTS_ENABLED;
    else process.env.DIRECT_PAYMENTS_ENABLED = prior;
  });
  it.each([list, services, pdf])(
    'publishes the euro catalogue without reading legacy pricing %#',
    async (get) => {
      const response = await get(new NextRequest('https://mythoria.pt/api/pricing'));
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toMatchObject({
        currency: 'EUR',
        taxInclusive: true,
        priceCents: { ebook: 500, premium_ebook: 900, self_print: 400, image_edits: 250 },
        unitsPerPack: { image_edits: 5, text_edits: 20 },
        print: { priceCents: { square: { firstCopy: 3900 } }, groundPerOrderCents: 900 },
      });
      expect(JSON.stringify(data)).not.toMatch(/credit/i);
    },
  );
});
