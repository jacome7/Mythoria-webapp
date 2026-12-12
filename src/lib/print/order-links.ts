export function printOrderNumber(id: string) {
  return id.slice(0, 8).toUpperCase();
}

export function printOrdersPath(locale: string) {
  return `/${locale}/print-orders`;
}

export function printOrderPath(locale: string, printRequestId: string, proofUnavailable = false) {
  const path = `${printOrdersPath(locale)}/${printRequestId}`;
  return proofUnavailable ? `${path}?proof=unavailable` : path;
}

export type PrintReviewLink = { action: 'approve' | 'report'; version: number };

export function printReviewPath(locale: string, printRequestId: string, link: PrintReviewLink) {
  const query = new URLSearchParams({ review: link.action, version: String(link.version) });
  return `${printOrderPath(locale, printRequestId)}?${query}`;
}
