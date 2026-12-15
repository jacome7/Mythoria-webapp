export function isDirectPaymentsEnabled() {
  return process.env.DIRECT_PAYMENTS_ENABLED === 'true';
}

export class DirectPaymentError extends Error {
  constructor(
    readonly code: string,
    readonly status = 409,
  ) {
    super(code);
    this.name = 'DirectPaymentError';
  }
}

export function requireDirectPayments() {
  if (!isDirectPaymentsEnabled()) throw new DirectPaymentError('direct_payments_disabled', 503);
}
