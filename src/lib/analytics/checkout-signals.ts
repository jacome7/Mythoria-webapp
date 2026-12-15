import { z } from 'zod';
import { christmasGiftPhase } from '@/lib/christmas-gifts';
import { DIRECT_PRICES, DIRECT_PRINT_PRICES } from '@/lib/direct-payments/catalog';
import { directEcommerceItem } from './ecommerce';
import { sanitizeAnalyticsEventParams } from './events';

const format = z.enum(
  Object.keys(DIRECT_PRINT_PRICES) as [
    keyof typeof DIRECT_PRINT_PRICES,
    ...(keyof typeof DIRECT_PRINT_PRICES)[],
  ],
);
const digital = z.enum(
  Object.keys(DIRECT_PRICES) as [keyof typeof DIRECT_PRICES, ...(keyof typeof DIRECT_PRICES)[]],
);
const shipping = { format, tier: z.enum(['mail', 'ground']) };

// No free text, URLs, order identifiers, prices or customer fields.
const signalSchema = z.union([
  z.strictObject({ name: z.literal('view_item'), product: digital }),
  z.strictObject({ name: z.literal('view_item'), product: z.literal('print'), format }),
  z.strictObject({ name: z.literal('add_shipping_info'), ...shipping }),
  z.strictObject({
    name: z.literal('print_quote_view'),
    ...shipping,
    destination: z.enum(['pt_mainland', 'other']),
  }),
  z.strictObject({
    name: z.literal('checkout_error'),
    product: z.union([digital, z.literal('print')]),
    code: z.enum(['quote', 'checkout', 'quote_changed', 'recovery_mismatch']),
  }),
]);
export type CheckoutSignal = z.infer<typeof signalSchema>;
export const checkoutObservation = z.strictObject({
  signal: signalSchema,
  grant: z.number().int().positive(),
  engagement: z.number().int().positive().max(1800000),
});

export function checkoutSignalParams(signal: CheckoutSignal, occurredAt: Date) {
  const item = directEcommerceItem('product' in signal ? signal.product : 'print');
  const active = christmasGiftPhase(occurredAt.getTime()) === 'delivery';
  return sanitizeAnalyticsEventParams(signal.name, {
    items: [item],
    item_id: item?.item_id,
    ...('format' in signal && { print_format: signal.format }),
    ...('tier' in signal && { shipping_tier: signal.tier }),
    ...(signal.name === 'checkout_error' && { error_code: signal.code }),
    ...(signal.name === 'print_quote_view' && {
      destination_class: signal.destination,
      offer_version: active ? 'christmas_2026' : 'standard',
      deadline_eligible: active && signal.destination === 'pt_mainland',
    }),
  });
}
