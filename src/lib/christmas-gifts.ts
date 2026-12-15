// Lisbon observes UTC throughout December. This offer is for 2026 only.
const start = Date.parse('2026-12-15T00:00:00Z');
const cutoff = Date.parse('2026-12-19T00:00:00Z');
const end = Date.parse('2026-12-26T00:00:00Z');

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
