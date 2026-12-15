import { christmasGiftPhase } from './christmas-gifts';

test.each([
  ['2026-12-14T23:59:59.999Z', 'hidden'],
  ['2026-12-15T00:00:00Z', 'delivery'],
  ['2026-12-18T23:59:59.999Z', 'delivery'],
  ['2026-12-19T00:00:00Z', 'lastMinute'],
  ['2026-12-25T23:59:59.999Z', 'lastMinute'],
  ['2026-12-26T00:00:00Z', 'hidden'],
  ['2027-12-18T12:00:00Z', 'hidden'],
])('Christmas gifts at %s show the %s phase', (time, phase) => {
  expect(christmasGiftPhase(Date.parse(time))).toBe(phase);
});
