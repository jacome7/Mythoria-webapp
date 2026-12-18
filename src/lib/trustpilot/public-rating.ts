/**
 * Homepage Trustpilot summary.
 * Change these two values when new reviews are published.
 */
export const TRUSTPILOT_SCORE: number = 4.7;
export const TRUSTPILOT_REVIEW_COUNT: number = 6;

export type TrustpilotRatingLabelKey =
  'ratingExcellent' | 'ratingGreat' | 'ratingAverage' | 'ratingPoor' | 'ratingBad';

/** Trustpilot's public word for a score: Excellent is 4.3–5. */
export function trustpilotRatingLabelKey(score: number): TrustpilotRatingLabelKey {
  if (score >= 4.3) return 'ratingExcellent';
  if (score >= 3.8) return 'ratingGreat';
  if (score >= 2.8) return 'ratingAverage';
  if (score >= 1.8) return 'ratingPoor';
  return 'ratingBad';
}

/** How full star `index` (0–4) is. 4.7 fills the last star to 70%. */
export function trustpilotStarFill(score: number, index: number): number {
  if (!Number.isFinite(score) || index < 0 || index > 4) return 0;
  const remaining = Math.min(5, Math.max(0, score)) - index;
  if (remaining >= 1) return 1;
  if (remaining <= 0) return 0;
  return Math.round(remaining * 1000) / 1000;
}
