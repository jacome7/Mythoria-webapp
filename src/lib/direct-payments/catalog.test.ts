import { priceDirectPrint, splitDirectPrice } from './catalog';
import { canonicalOptions, checkoutLocale, directCheckoutInput } from './order-input';

describe('direct price rules', () => {
  it.each(['en-US', 'pt-PT', 'es-ES', 'fr-FR', 'de-DE'])(
    'keeps checkout in the active %s interface',
    (locale) => {
      expect(checkoutLocale(`/${locale}/payment-return?request=test`, 'en-US')).toBe(locale);
    },
  );

  it('uses the account language when the checkout path has no supported locale', () => {
    expect(checkoutLocale(undefined, 'pt')).toBe('pt-PT');
    expect(checkoutLocale('/xx/payment-return', 'fr-FR')).toBe('fr-FR');
    expect(checkoutLocale('/help?next=/en-US/payment-return', 'de-DE')).toBe('de-DE');
  });

  it.each([
    [0, false, 0, 500],
    [0, true, 0, 500],
    [20, false, 0, 500],
    [450, true, 450, 50],
    [499, true, 450, 50],
    [500, true, 500, 0],
    [501, true, 500, 0],
  ])(
    'splits a €5 order with balance %d and wallet %p',
    (balance, useWallet, walletCents, stripeCents) => {
      expect(splitDirectPrice(500, balance, useWallet)).toEqual({ walletCents, stripeCents });
    },
  );

  it('charges mailing once through the first copy and extra A5 chapters on each copy', () => {
    expect(priceDirectPrint({ format: 'softcover', copies: 3, delivery: 'mail' }, 6)).toBe(6900);
    expect(priceDirectPrint({ format: 'hardcover', copies: 3, delivery: 'ground' }, 6)).toBe(11100);
    expect(priceDirectPrint({ format: 'square', copies: 3, delivery: 'ground' }, 10)).toBe(10400);
  });

  it('requires a target for fulfillment and only accepts a bounded, canonical pack quantity', () => {
    const requestKey = 'fc880a09-e8b7-4b89-a762-3fae4f305fc5';
    expect(directCheckoutInput.safeParse({ requestKey, product: 'ebook' }).success).toBe(false);
    expect(directCheckoutInput.safeParse({ requestKey, product: 'text_edits' }).success).toBe(true);
    expect(canonicalOptions({ product: 'text_edits', options: undefined })).toEqual({ packs: 1 });
    expect(() => canonicalOptions({ product: 'text_edits', options: { packs: 11 } })).toThrow();
    expect(() =>
      canonicalOptions({
        product: 'print',
        options: { format: 'softcover', copies: 1, delivery: 'mail', price: 1 },
      }),
    ).toThrow();
  });
});
