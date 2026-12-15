import { getCheckoutAnalytics } from '@/lib/analytics/checkout-client';
import type {
  DirectOptions,
  DirectOrderStatus,
  DirectProduct,
} from '@/lib/direct-payments/catalog';

export interface CheckoutInput {
  product: DirectProduct;
  targetId?: string;
  options?: Record<string, unknown>;
}

export interface DirectQuote {
  id?: string;
  priceCents: number;
  walletCents: number;
  stripeCents: number;
  balanceCents: number;
  isFree: boolean;
  packCount?: number;
  unitsAdded?: number;
  status?: DirectOrderStatus;
  dispatchPending?: boolean;
}

export function checkoutButtonLabel(
  quote?: DirectQuote,
  paidLabel: 'payAndContinue' | 'payAndGenerate' = 'payAndContinue',
) {
  if (quote?.status === 'ready') return 'resumeOrder';
  if (quote?.status === 'pending_payment') return 'resume';
  if (quote?.stripeCents) return paidLabel;
}

export interface DirectBalance {
  balanceCents: number;
  freeEbooks: number;
  freeImageEdits: number;
  freeTextEdits: number;
  purchasedImageEdits: number;
  purchasedTextEdits: number;
}

export interface DirectOrder extends Omit<DirectQuote, 'balanceCents'> {
  id: string;
  requestKey: string;
  status: DirectOrderStatus;
  product: DirectProduct;
  targetId: string | null;
  actionId?: string | null;
  options?: DirectOptions | null;
  restoredAt?: string | null;
  printTicketPending?: boolean;
  printOrderAvailable?: boolean;
}

export interface CheckoutStatus {
  balanceCents?: number;
  order: DirectOrder;
  checkoutUrl: string | null;
}

export type ActionKind =
  | 'ebook'
  | 'audiobook'
  | 'self_print'
  | 'print'
  | 'text_edit'
  | 'image_edit'
  | 'translate'
  | 'premium_edit';

export interface CheckoutAction {
  kind: ActionKind;
  storyId: string;
  body: Record<string, unknown>;
  returnTo?: string;
  duplicate?: boolean;
}

export interface PendingCheckout {
  input: CheckoutInput;
  action: CheckoutAction;
  returnPath: string;
  requestKey: string;
  orderId?: string;
  expected?: { priceCents: number; walletCents: number; stripeCents: number };
  result?: Record<string, unknown>;
}

export class CheckoutError extends Error {
  constructor(readonly code?: string) {
    super(code);
  }
}

export async function checkoutRequest<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(path, {
    cache: 'no-store',
    signal,
    ...(body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
  });
  const data = await response.json();
  if (!response.ok) throw new CheckoutError(data.code ?? data.error);
  return data;
}

export function directQuote(input: CheckoutInput, signal?: AbortSignal) {
  return checkoutRequest<DirectQuote>('/api/direct-payments/quote', input, signal);
}

export function directBalance(signal?: AbortSignal) {
  return checkoutRequest<DirectBalance>('/api/direct-payments/balance', undefined, signal);
}

export function getDirectCheckout(orderId: string, signal?: AbortSignal) {
  return checkoutRequest<CheckoutStatus>(
    `/api/direct-payments/orders/${encodeURIComponent(orderId)}`,
    undefined,
    signal,
  );
}

export function matchesCheckout(input: CheckoutInput, order: DirectOrder) {
  if (input.product !== order.product || (input.targetId ?? null) !== order.targetId) return false;
  if (!input.options) return input.product !== 'print';
  const options = order.options as Record<string, unknown> | null | undefined;
  return (
    !!options &&
    Object.keys(options).length === Object.keys(input.options).length &&
    Object.entries(input.options).every(([field, value]) => options[field] === value)
  );
}

export function formatEuros(cents: number, locale: string) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100);
}

function storageKey(requestKey: string) {
  return `mythoria:direct-payment:${requestKey}`;
}

const recoveryKey = 'mythoria:direct-payment:resume';

export function saveCheckoutLink(orderId: string, returnTo: string | undefined) {
  if (!returnTo) return;
  try {
    // Keep only the route, without query/form data, for finding this action after a tab closes.
    const path = new URL(returnTo, location.origin);
    if (path.origin === location.origin) {
      localStorage.setItem(`${recoveryKey}:${orderId}`, path.pathname);
    }
  } catch {
    // In-tab recovery uses session storage even when durable browser storage is unavailable.
  }
}

export function loadCheckoutLink(orderId: string): string | undefined {
  try {
    const path = localStorage.getItem(`${recoveryKey}:${orderId}`);
    if (path) return path;
    const raw = localStorage.getItem(recoveryKey);
    const saved = raw ? JSON.parse(raw) : null;
    if (saved?.orderId === orderId && typeof saved.path === 'string') return saved.path;
  } catch {
    // Product links from the signed-in order are still available.
  }
}

export function loadCheckout(requestKey: string): PendingCheckout | null {
  try {
    const value = sessionStorage.getItem(storageKey(requestKey));
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

export function saveCheckout(pending: PendingCheckout) {
  try {
    sessionStorage.setItem(storageKey(pending.requestKey), JSON.stringify(pending));
  } catch {
    // The verified order is available through payment history if the tab cannot persist inputs.
  }
}

export function removeCheckout(requestKey: string) {
  try {
    sessionStorage.removeItem(storageKey(requestKey));
  } catch {
    // The server order remains authoritative.
  }
}

export function checkoutReturnPath(locale: string, orderId: string) {
  return `/${locale}/payment-return?directOrderId=${encodeURIComponent(orderId)}`;
}

export function bookReviewPath(locale: string, storyId: string, orderId?: string) {
  const query = new URLSearchParams({ edit: storyId });
  if (orderId) query.set('recoverOrder', orderId);
  else query.set('retry', '1');
  return `/${locale}/tell-your-story/step-5?${query}`;
}

export function saveConfirmedCheckout(
  pending: PendingCheckout,
  order: DirectOrder,
  locale: string,
) {
  const returnPath = `/${locale}/payment-return?request=${order.requestKey}`;
  saveCheckout({
    ...pending,
    requestKey: order.requestKey,
    returnPath,
    orderId: order.id,
    result: undefined,
  });
  if (order.requestKey !== pending.requestKey) removeCheckout(pending.requestKey);
  saveCheckoutLink(order.id, pending.action.returnTo);
  return checkoutReturnPath(locale, order.id);
}

export async function startCheckout(pending: PendingCheckout) {
  const measurement = pending.expected?.stripeCents ? await getCheckoutAnalytics() : undefined;
  return checkoutRequest<CheckoutStatus>('/api/direct-payments/checkout', {
    ...pending.input,
    requestKey: pending.requestKey,
    returnPath: pending.returnPath,
    expected: pending.expected,
    analyticsContext:
      measurement?.analyticsContext && measurement.currentGrant()
        ? measurement.analyticsContext
        : undefined,
    ...(pending.action.kind === 'ebook' && {
      bookDetails: {
        customAuthor: pending.action.body.customAuthor,
        dedicationMessage: pending.action.body.dedicationMessage,
      },
    }),
    ...(pending.action.kind === 'print' && { printSelection: pending.action.body }),
  });
}
