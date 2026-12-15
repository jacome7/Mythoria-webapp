import {
  landingAcquisition,
  stageAcquisition,
  takeAcquisition,
  safeAcquisition,
} from './acquisition';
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

it('retains the single approved manual label alongside a dynamic template in either order', () => {
  const params = new URLSearchParams(
    'utm_source=chatgpt&utm_medium=cpc&utm_campaign=123&utm_content=private&oppref=private',
  );
  params.append('utm_campaign', 'kids_adventures');
  expect(landingAcquisition(params, false)).toEqual({
    utm_source: 'chatgpt',
    utm_medium: 'cpc',
    utm_campaign: 'kids_adventures',
  });
  params.append('utm_campaign', 'romance');
  expect(landingAcquisition(params, true)).not.toHaveProperty('utm_campaign');
  params.set('utm_campaign', 'romance');
  params.append('utm_campaign', '{campaign_id}');
  expect(landingAcquisition(params, false).utm_campaign).toBe('romance');
});

it.each(['gclid', 'gbraid', 'wbraid'])(
  'classifies only consented %s without sending the identifier to GA',
  (key) => {
    const query = new URLSearchParams({ [key]: 'private-sentinel' });
    expect(landingAcquisition(query, false)).toEqual({});
    expect(safeAcquisition(landingAcquisition(query, true))).toEqual({
      campaign_source: 'google',
      campaign_medium: 'cpc',
    });
    query.set('utm_source', 'newsletter');
    query.set('utm_medium', 'email');
    expect(landingAcquisition(query, true).utm_source).toBe('newsletter');
    query.append('utm_source', 'google');
    expect(safeAcquisition(landingAcquisition(query, true))).toBeUndefined();
  },
);
