import { z } from 'zod';
import { normalizeLocale, SUPPORTED_LOCALES } from '@/utils/locale-utils';
import { isDirectPackProduct } from './catalog';
import { DirectPaymentError } from './flags';

const product = z.enum([
  'ebook',
  'premium_ebook',
  'audiobook',
  'self_print',
  'image_edits',
  'text_edits',
  'print',
]);
const printOptions = z
  .object({
    format: z.enum(['softcover', 'hardcover', 'square']),
    copies: z.number().int().min(1).max(10),
    delivery: z.enum(['mail', 'ground']),
  })
  .strict();
const packOptions = z.object({ packs: z.number().int().min(1).max(10) }).strict();
export const directQuoteInput = z
  .object({
    product,
    targetId: z.uuid().optional(),
    options: z.unknown().optional(),
    useWallet: z.boolean().default(true),
  })
  .superRefine((request, ctx) => {
    const pack = isDirectPackProduct(request.product);
    if (pack === Boolean(request.targetId)) {
      ctx.addIssue({ code: 'custom', message: 'invalid_target', path: ['targetId'] });
    }
  });
export const directCheckoutInput = directQuoteInput.safeExtend({
  requestKey: z.uuid(),
  bookDetails: z
    .object({
      customAuthor: z.string().max(255).optional(),
      dedicationMessage: z.string().max(2000).optional(),
    })
    .strict()
    .optional(),
  returnPath: z.string().max(2048).optional(),
  expected: z
    .object({
      priceCents: z.number().int().nonnegative(),
      walletCents: z.number().int().nonnegative(),
      stripeCents: z.number().int().nonnegative(),
    })
    .optional(),
});

export type DirectQuoteRequest = z.infer<typeof directQuoteInput>;
export type DirectCheckoutRequest = z.infer<typeof directCheckoutInput>;

// Keep hosted Checkout in the language of this purchase, even if the account
// was created in another language. Older clients may omit the return path.
export function checkoutLocale(returnPath?: string, preferredLocale?: string | null) {
  const segment = returnPath?.match(/^\/([^/]+)\/payment-return(?:[?#]|$)/)?.[1];
  return normalizeLocale(
    segment && SUPPORTED_LOCALES.includes(segment) ? segment : (preferredLocale ?? undefined),
  );
}

export function canonicalOptions(input: Pick<DirectQuoteRequest, 'product' | 'options'>) {
  if (input.product === 'print') return printOptions.parse(input.options);
  if (isDirectPackProduct(input.product)) return packOptions.parse(input.options ?? { packs: 1 });
  if (input.options !== undefined && input.options !== null)
    throw new DirectPaymentError('invalid_direct_options', 400);
  return null;
}

export function sameOptions(a: unknown, b: unknown) {
  if (a === null || b === null) return a === b;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const left = Object.entries(a);
  const right = b as Record<string, unknown>;
  return (
    left.length === Object.keys(right).length && left.every(([key, value]) => right[key] === value)
  );
}
