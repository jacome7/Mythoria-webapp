import type { LuluOrderQuote } from './client';

export const fasterLuluShippingLevel = 'GROUND';

export function fasterLuluShippingOffer<
  T extends Pick<LuluOrderQuote, 'shippingLevel' | 'totalEur' | 'estimatedArrival'>,
>(cheapest: T, options: readonly T[]): T | undefined {
  const ground = options.find((option) => option.shippingLevel === fasterLuluShippingLevel);
  if (!ground || ground.totalEur <= cheapest.totalEur) return undefined;

  const groundArrival = ground.estimatedArrival;
  const cheapestArrival = cheapest.estimatedArrival;
  if (
    groundArrival &&
    cheapestArrival &&
    groundArrival.latest >= cheapestArrival.latest &&
    groundArrival.earliest >= cheapestArrival.earliest
  ) {
    return undefined;
  }
  return ground;
}
