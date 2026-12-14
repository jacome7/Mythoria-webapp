import {
  DIRECT_PRICES,
  DIRECT_PRINT_PRICES,
  DIRECT_EDIT_PACK_UNITS,
  DIRECT_PRINT_EXTRA_CHAPTER_CENTS,
  DIRECT_PRINT_GROUND_CENTS,
} from './catalog';

// A public list price is never an authorization to pay or a promise of availability.
export function publicEuroPrices() {
  return Response.json(
    {
      success: true,
      currency: 'EUR',
      taxInclusive: true,
      priceCents: { ...DIRECT_PRICES, manual_edit: 0 },
      unitsPerPack: DIRECT_EDIT_PACK_UNITS,
      print: {
        priceCents: DIRECT_PRINT_PRICES,
        includedA5Chapters: 4,
        extraA5ChapterCentsPerCopy: DIRECT_PRINT_EXTRA_CHAPTER_CENTS,
        standardDeliveryCents: 0,
        groundPerOrderCents: DIRECT_PRINT_GROUND_CENTS,
      },
      quote: '/api/direct-payments/quote',
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}
