import { trustpilotRatingLabelKey, trustpilotStarFill } from './public-rating';

it('names each Trustpilot band and fills only the fractional star', () => {
  expect(trustpilotRatingLabelKey(4.7)).toBe('ratingExcellent');
  expect([0, 1, 2, 3, 4].map((index) => trustpilotStarFill(4.7, index))).toEqual([
    1, 1, 1, 1, 0.7,
  ]);
  expect(trustpilotRatingLabelKey(4.2)).toBe('ratingGreat');
  expect(trustpilotStarFill(4.2, 3)).toBe(1);
  expect(trustpilotStarFill(4.2, 4)).toBe(0.2);
  expect(trustpilotRatingLabelKey(3.2)).toBe('ratingAverage');
  expect(trustpilotStarFill(5, 4)).toBe(1);
  expect(trustpilotStarFill(0, 0)).toBe(0);
  expect(trustpilotStarFill(9, 4)).toBe(1);
  expect(trustpilotStarFill(Number.NaN, 0)).toBe(0);
});
