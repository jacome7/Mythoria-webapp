import { stageAcquisition, takeAcquisition, safeAcquisition } from './acquisition';
const campaign = {
  utm_source: 'google',
  utm_medium: 'cpc',
  utm_campaign: 'romance',
  gclid: 'private',
  utm_term: 'private',
};
it('accepts only approved campaign fields on one view', () => {
  stageAcquisition(1, '/pt-PT', campaign);
  expect(takeAcquisition(1, '/pt-PT')).toEqual({
    campaign_source: 'google',
    campaign_medium: 'cpc',
    campaign_name: 'romance',
  });
  expect(takeAcquisition(1, '/pt-PT')).toBeUndefined();
  expect(safeAcquisition({ ...campaign, utm_campaign: 'private' })).not.toHaveProperty(
    'campaign_name',
  );
  expect(safeAcquisition({ ...campaign, utm_source: 'private' })).toBeUndefined();
});
it('does not carry a campaign across paths or consent grants', () => {
  stageAcquisition(1, '/pt-PT', campaign);
  expect(takeAcquisition(2, '/pt-PT')).toBeUndefined();
  stageAcquisition(1, '/pt-PT', campaign);
  expect(takeAcquisition(1, '/en-US')).toBeUndefined();
});
