/** Gross cents, using the same server catalogue unit price charged by Stripe. */
export function creditLineCents(unitPrice: number, quantity: number) {
  return Math.round(unitPrice * 100) * quantity;
}
