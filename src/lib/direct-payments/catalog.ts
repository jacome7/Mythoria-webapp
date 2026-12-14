export const DIRECT_PRICES = {
  ebook: 500,
  premium_ebook: 900,
  audiobook: 300,
  self_print: 400,
  image_edits: 250,
  text_edits: 250,
} as const;

export const DIRECT_EDIT_PACK_UNITS = { image_edits: 5, text_edits: 20 } as const;

export const DIRECT_PRINT_PRICES = {
  softcover: { firstCopy: 2700, extraCopy: 1800 },
  hardcover: { firstCopy: 3800, extraCopy: 2900 },
  square: { firstCopy: 3900, extraCopy: 2800 },
} as const;

export const DIRECT_STRIPE_MINIMUM_CENTS = 50;
export const DIRECT_PRINT_EXTRA_CHAPTER_CENTS = 100;
export const DIRECT_PRINT_GROUND_CENTS = 900;

export type DirectProduct = keyof typeof DIRECT_PRICES | 'print';
export type DirectPackProduct = keyof typeof DIRECT_EDIT_PACK_UNITS;
export type DirectPrintOptions = {
  format: keyof typeof DIRECT_PRINT_PRICES;
  copies: number;
  delivery: 'mail' | 'ground';
};
export type DirectOptions = DirectPrintOptions | { packs: number };
export type DirectOrderStatus = 'pending_payment' | 'ready' | 'consumed' | 'expired' | 'refunded';
export const openDirectRefundStatuses = ['pending', 'requires_action'] as const;

export function priceDirectPrint(options: DirectPrintOptions, chapterCount: number) {
  const { firstCopy, extraCopy } = DIRECT_PRINT_PRICES[options.format];
  const chapters = options.format === 'square' ? 0 : Math.max(0, chapterCount - 4);
  return (
    firstCopy +
    extraCopy * (options.copies - 1) +
    chapters * options.copies * DIRECT_PRINT_EXTRA_CHAPTER_CENTS +
    (options.delivery === 'ground' ? DIRECT_PRINT_GROUND_CENTS : 0)
  );
}

export function splitDirectPrice(priceCents: number, balanceCents: number, useWallet = true) {
  const available = useWallet ? Math.min(balanceCents, priceCents) : 0;
  const walletCents =
    available < priceCents
      ? Math.min(available, Math.max(0, priceCents - DIRECT_STRIPE_MINIMUM_CENTS))
      : available;
  return { walletCents, stripeCents: priceCents - walletCents };
}

export function isDirectPackProduct(product: DirectProduct): product is DirectPackProduct {
  return product === 'image_edits' || product === 'text_edits';
}
