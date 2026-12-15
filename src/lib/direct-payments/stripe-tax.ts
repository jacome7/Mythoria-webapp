import type Stripe from 'stripe';
import type { DirectProduct } from './catalog';
import { DirectPaymentError } from './flags';

export function directStripeTaxCode(product: DirectProduct): string {
  let code: unknown;
  try {
    code = JSON.parse(process.env.DIRECT_STRIPE_TAX_CODES_JSON ?? '{}')?.[product];
  } catch {
    throw new DirectPaymentError('tax_code_missing', 503);
  }
  if (typeof code !== 'string' || !/^txcd_\d{8}$/.test(code))
    throw new DirectPaymentError('tax_code_missing', 503);
  return code;
}

export function snapshotDirectStripeTax(session: Stripe.Checkout.Session) {
  return {
    enabled: session.automatic_tax?.enabled ?? null,
    status: session.automatic_tax?.status ?? null,
    amountTaxCents: session.total_details?.amount_tax ?? null,
    taxes:
      session.total_details?.breakdown?.taxes.map((tax) => ({
        amountCents: tax.amount,
        taxableAmountCents: tax.taxable_amount,
        reason: tax.taxability_reason,
        rate: tax.rate?.effective_percentage ?? null,
        statutoryRate: tax.rate?.percentage ?? null,
        rateType: tax.rate?.rate_type ?? null,
        taxType: tax.rate?.tax_type ?? null,
        inclusive: tax.rate?.inclusive ?? null,
        country: tax.rate?.country ?? null,
        state: tax.rate?.state ?? null,
        jurisdiction: tax.rate?.jurisdiction ?? null,
        jurisdictionLevel: tax.rate?.jurisdiction_level ?? null,
      })) ?? null,
  };
}

export type DirectStripeTaxSnapshot = ReturnType<typeof snapshotDirectStripeTax>;
