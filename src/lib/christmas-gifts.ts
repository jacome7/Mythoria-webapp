// Lisbon observes UTC throughout December. This offer is for 2026 only.
export const CHRISTMAS_DELIVERY_BY = '2026-12-24';
const start = Date.parse('2026-12-15T00:00:00Z');
const cutoff = Date.parse('2026-12-20T00:00:00Z');
const end = Date.parse('2026-12-26T00:00:00Z');

export type GiftDestination = { country: string; postalCode: string };

// PT postal prefixes 9xxx are reserved for Madeira and the Azores.
// Missing or incomplete postcodes cannot establish eligibility.
export function isMainlandPortugal(address: GiftDestination) {
  return (
    address.country?.trim().toUpperCase() === 'PT' &&
    /^[1-8]\d{3}[- ]?\d{3}$/.test(address.postalCode?.trim() ?? '')
  );
}

export function christmasDeliveryApplies(address: GiftDestination, capturedAt?: Date | null) {
  return Boolean(
    capturedAt &&
    christmasGiftPhase(capturedAt.getTime()) === 'delivery' &&
    isMainlandPortugal(address),
  );
}

export function christmasGiftPhase(now: number) {
  if (now < start || now >= end) return 'hidden';
  return now < cutoff ? 'delivery' : 'lastMinute';
}

export type ChristmasGiftPhase = ReturnType<typeof christmasGiftPhase>;

export function subscribeToChristmasGifts(refresh: () => void) {
  let timer: number | undefined;
  function schedule() {
    window.clearTimeout(timer);
    const now = Date.now();
    const next = [start, cutoff, end].find((date) => date > now);
    if (next !== undefined) {
      timer = window.setTimeout(update, Math.min(next - now, 2_147_483_647));
    }
  }
  function update() {
    schedule();
    refresh();
  }
  schedule();
  window.addEventListener('pageshow', update);
  document.addEventListener('visibilitychange', update);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('pageshow', update);
    document.removeEventListener('visibilitychange', update);
  };
}
