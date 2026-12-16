import { sanitizeAnalyticsEventParams } from '@/lib/analytics/events';
import { getTrustpilotConfig } from './config';

it.each([
  'trustpilot_section_view',
  'trustpilot_profile_click',
  'trustpilot_review_click',
  'trustpilot_collector_loaded',
  'trustpilot_collector_error',
])('only permits placement and locale for %s', (event) => {
  const dimensions = { placement: 'community', locale: 'pt-PT' };
  expect(
    sanitizeAnalyticsEventParams(event, {
      ...dimensions,
      primary_intent: 'gift',
      email: 'private',
      page_location: '/secret',
      story_id: 'private',
    }),
  ).toEqual(dimensions);
  expect(sanitizeAnalyticsEventParams(event, { ...dimensions, placement: 'private' })).toBeNull();
  expect(sanitizeAnalyticsEventParams(event, { ...dimensions, locale: 'private' })).toBeNull();
});
it('keeps new invitations, collector network access and established links separately gated', () => {
  const env = process.env;
  try {
    process.env = { NODE_ENV: 'test' };
    expect(getTrustpilotConfig()).toEqual({
      homepage: true,
      collector: false,
      established: false,
      invitations: false,
    });
    process.env.TRUSTPILOT_ESTABLISHED_PROFILE = 'true';
    expect(getTrustpilotConfig()).toMatchObject({
      established: true,
      collector: false,
      invitations: false,
    });
  } finally {
    process.env = env;
  }
});
