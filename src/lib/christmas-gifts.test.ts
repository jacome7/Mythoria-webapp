import {
  christmasDeliveryApplies,
  christmasGiftPhase,
  isMainlandPortugal,
} from './christmas-gifts';

test.each([
  ['2026-12-14T23:59:59.999Z', 'hidden'],
  ['2026-12-15T00:00:00Z', 'delivery'],
  ['2026-12-19T00:00:00Z', 'delivery'],
  ['2026-12-19T23:59:59.999Z', 'delivery'],
  ['2026-12-20T00:00:00Z', 'lastMinute'],
  ['2026-12-25T23:59:59.999Z', 'lastMinute'],
  ['2026-12-26T00:00:00Z', 'hidden'],
  ['2027-12-18T12:00:00Z', 'hidden'],
])('Christmas gifts at %s show the %s phase', (time, phase) => {
  expect(christmasGiftPhase(Date.parse(time))).toBe(phase);
});

test.each([
  ['PT', '1000-001', true],
  [' pt ', ' 8000 001 ', true],
  ['PT', '8900001', true],
  ['PT', '9000-001', false],
  ['PT', '9500-001', false],
  ['PT', '0000-000', false],
  ['PT', '1000', false],
  ['PT', '', false],
  ['ES', '1000-001', false],
])('checks mainland destination %s %s', (country, postalCode, eligible) => {
  expect(isMainlandPortugal({ country: String(country), postalCode: String(postalCode) })).toBe(
    eligible,
  );
});

test('the frozen payment time controls eligibility across midnight', () => {
  const address = { country: 'PT', postalCode: '1000-001' };
  const paid = new Date('2026-12-19T23:59:59.999Z');
  expect(christmasDeliveryApplies(address, paid)).toBe(true);
  expect(christmasDeliveryApplies({ ...address, postalCode: '9000-001' }, paid)).toBe(false);
  expect(christmasDeliveryApplies(address, new Date('2026-12-20T00:00:00Z'))).toBe(false);
  expect(christmasDeliveryApplies(address, null)).toBe(false);
});
