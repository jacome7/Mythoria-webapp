export function normalizeContactCategory(category: string): string {
  return category === 'credits' || category === 'buy_credits' ? 'balance_and_payments' : category;
}
