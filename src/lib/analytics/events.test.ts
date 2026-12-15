import { sanitizeAnalyticsEventParams } from './events';

describe('GA4 runtime event contract', () => {
  it('identifies direct print requests without counting another purchase', () => {
    const params = {
      action_type: 'print_order',
      number_of_copies: 2,
      funding_source: 'direct_payment',
    };
    expect(
      sanitizeAnalyticsEventParams('print_order_requested', {
        ...params,
        value: 45,
        currency: 'EUR',
      }),
    ).toEqual(params);
  });
  it('requires recommended auth and commerce parameters', () => {
    expect(sanitizeAnalyticsEventParams('sign_up', { method: 'google' })).toEqual({
      method: 'google',
    });
    expect(sanitizeAnalyticsEventParams('sign_up', { sign_up_method: 'google' })).toBeNull();
    expect(
      sanitizeAnalyticsEventParams('purchase', {
        transaction_id: '00000000-0000-4000-8000-000000000001',
        currency: 'EUR',
        value: 10,
        tax: 0,
        items: [{ item_id: 'credit_package_starter' }],
      }),
    ).not.toBeNull();
  });

  it('accepts approved direct products and an unpriced checkout selection', () => {
    expect(
      sanitizeAnalyticsEventParams('begin_checkout', {
        currency: 'EUR',
        items: [{ item_id: 'direct_print', quantity: 1, item_name: 'Overridden name' }],
      }),
    ).toEqual({
      currency: 'EUR',
      items: [
        {
          item_id: 'direct_print',
          item_name: 'Printed book',
          item_category: 'Services',
          quantity: 1,
        },
      ],
    });
    expect(
      sanitizeAnalyticsEventParams('begin_checkout', {
        currency: 'EUR',
        items: [{ item_id: 'direct_arbitrary_product', quantity: 1 }],
      }),
    ).toBeNull();
  });

  it('strips auth path and return parameters from a signup event', () => {
    expect(
      sanitizeAnalyticsEventParams('sign_up', {
        method: 'email',
        landing_path: '/en-US/sign-up',
        return_url: '/en-US/buy-credits?package=2',
        campaign_source: 'chatgpt',
        campaign_medium: 'paid',
        campaign_name: 'private unapproved input',
      }),
    ).toEqual({ method: 'email', campaign_source: 'chatgpt', campaign_medium: 'paid' });
  });

  it('blocks PII, content, raw click identifiers, and non-snake-case parameters', () => {
    expect(
      sanitizeAnalyticsEventParams('story_generation_completed', {
        story_id: 'story-1',
        landing_path: '/pt-PT/lp/example',
        email: 'person@example.com',
        prompt: 'private prompt',
        gclid: 'raw-click-id',
        firstLandingPath: '/wrong-name',
      }),
    ).toEqual({});
  });

  it('requires a valid story-share open contract', () => {
    expect(sanitizeAnalyticsEventParams('story_share_open', { content_type: 'story' })).toBeNull();
    expect(
      sanitizeAnalyticsEventParams('story_share_open', {
        content_type: 'story',
        story_share_method: 'copy_link',
        story_share_scope: 'public',
        story_share_item_id: 'a1b2c3d4e5f6',
        story_id: 'raw-story-id',
      }),
    ).toEqual({
      content_type: 'story',
      story_share_method: 'copy_link',
      story_share_scope: 'public',
      story_share_item_id: 'a1b2c3d4e5f6',
    });
  });
});
