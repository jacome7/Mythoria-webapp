import type Stripe from 'stripe';
import { snapshotDirectStripeTax } from '@/lib/direct-payments/stripe-tax';
import {
  effectiveVatRateFromStripe,
  DirectKeyInvoiceTaxHold,
  selectDirectKeyInvoiceTax,
  selectKeyInvoiceTax,
} from './config';

const stripeTax = {
  amount: 9,
  taxable_amount: 41,
  taxability_reason: 'standard_rated',
  rate: {
    country: 'PT',
    state: null,
    jurisdiction: 'Portugal',
    jurisdiction_level: 'country',
    effective_percentage: 23,
    percentage: 23,
    rate_type: 'percentage',
    tax_type: 'vat',
    inclusive: true,
  },
};

function snapshot(taxes?: Record<string, unknown>[]) {
  return snapshotDirectStripeTax({
    automatic_tax: { enabled: true, status: 'complete' },
    total_details: { amount_tax: 9, ...(taxes && { breakdown: { taxes } }) },
  } as unknown as Stripe.Checkout.Session);
}

describe('KeyInvoice direct Stripe VAT selection', () => {
  const taxIdByRate = { '6': 'TAX6', '23': 'TAX23' };
  const input = {
    amountTotalCents: 50,
    taxIdByRate,
    taxSnapshot: snapshot([stripeTax]),
  };

  it('uses the confirmed Stripe rate when cent rounding obscures the rate', () => {
    expect(selectDirectKeyInvoiceTax(input)).toEqual({
      taxId: 'TAX23',
      vatRate: 23,
      effectiveVatRate: 23,
      usedFallback: false,
      sourceKey: '23',
    });
    expect(input.taxSnapshot.taxes?.[0]).toMatchObject({
      rate: 23,
      statutoryRate: 23,
      reason: 'standard_rated',
      jurisdiction: 'Portugal',
      taxableAmountCents: 41,
    });
  });

  it('uses the reduced book rate without deriving it from the rounded 28 cents', () => {
    const taxSnapshot = snapshot([
      {
        ...stripeTax,
        amount: 28,
        taxable_amount: 472,
        taxability_reason: 'reduced_rated',
        rate: { ...stripeTax.rate, percentage: 6, effective_percentage: 6 },
      },
    ]);
    taxSnapshot.amountTaxCents = 28;
    expect(
      selectDirectKeyInvoiceTax({ amountTotalCents: 500, taxSnapshot, taxIdByRate }),
    ).toMatchObject({ taxId: 'TAX6', vatRate: 6, usedFallback: false });
  });

  it.each([
    [
      'not collecting VAT',
      snapshot([
        {
          ...stripeTax,
          amount: 0,
          taxability_reason: 'not_collecting',
          rate: { ...stripeTax.rate, effective_percentage: 0 },
        },
      ]),
    ],
    ['missing evidence', undefined],
    ['missing breakdown', snapshot()],
    ['multi-rate tax', snapshot([stripeTax, stripeTax])],
    [
      'reverse charge even with a statutory rate',
      snapshot([
        {
          ...stripeTax,
          amount: 0,
          taxability_reason: 'reverse_charge',
          rate: { ...stripeTax.rate, effective_percentage: 0 },
        },
      ]),
    ],
    [
      'foreign VAT at the same rate',
      snapshot([{ ...stripeTax, rate: { ...stripeTax.rate, country: 'PL' } }]),
    ],
    [
      'regional VAT',
      snapshot([
        { ...stripeTax, rate: { ...stripeTax.rate, jurisdiction_level: 'state', state: '20' } },
      ]),
    ],
    ['inconsistent tax amount', snapshot([{ ...stripeTax, amount: 8 }])],
  ])('holds %s', (_description, taxSnapshot) => {
    expect(() => selectDirectKeyInvoiceTax({ ...input, taxSnapshot })).toThrow(
      DirectKeyInvoiceTaxHold,
    );
  });

  it('requires an exact configured rate', () => {
    expect(() => selectDirectKeyInvoiceTax({ ...input, taxIdByRate: { '22.9': 'OTHER' } })).toThrow(
      'no exact KeyInvoice rate mapping is configured',
    );
  });

  it('preserves the fallback for historical credit orders', () => {
    expect(
      selectKeyInvoiceTax({
        amountTotalCents: 50,
        amountTaxCents: 0,
        taxIdByRate,
        fallbackTaxId: 'TAX6',
      }),
    ).toMatchObject({ taxId: 'TAX6', vatRate: 6, usedFallback: true });
  });
});

describe('effectiveVatRateFromStripe', () => {
  it('calculates the effective VAT rate from tax-inclusive Stripe totals', () => {
    expect(effectiveVatRateFromStripe(500, 28)).toBe(5.93);
  });
});

describe('selectKeyInvoiceTax', () => {
  it('maps Stripe rounded 6% tax to the configured 6% KeyInvoice tax id', () => {
    const selection = selectKeyInvoiceTax({
      amountTotalCents: 500,
      amountTaxCents: 28,
      taxIdByRate: { '6': 'TAX6' },
      fallbackTaxId: 'FALLBACK6',
    });

    expect(selection).toMatchObject({
      taxId: 'TAX6',
      vatRate: 6,
      usedFallback: false,
    });
  });

  it('uses the requested fallback tax id when no mapping matches', () => {
    const selection = selectKeyInvoiceTax({
      amountTotalCents: 1000,
      amountTaxCents: 187,
      taxIdByRate: { '6': 'TAX6' },
      fallbackTaxId: 'FALLBACK6',
    });

    expect(selection).toMatchObject({
      taxId: 'FALLBACK6',
      vatRate: 6,
      usedFallback: true,
    });
  });
});
