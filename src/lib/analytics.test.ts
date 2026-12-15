import {
  clearGoogleAnalyticsContextCache,
  getGoogleAnalyticsContext,
  trackEvent,
  trackStoryCreation,
} from './analytics';
import { trackTrustpilot } from './trustpilot/analytics';
import type { GA4CheckoutPayload } from './analytics/ecommerce';
import { startEngagementInterval } from './analytics/engagement';

const checkout: GA4CheckoutPayload = {
  currency: 'EUR',
  value: 38,
  credits_purchased: 400,
  items: [
    {
      item_id: 'credit_package_starter',
      item_name: '100 Mythoria Credits',
      item_brand: 'Mythoria',
      item_category: 'Credits',
      item_variant: 'starter',
      price: 10,
      quantity: 2,
    },
  ],
};

function grantAnalyticsConsent(): void {
  document.cookie = `mythoria_consent=${encodeURIComponent(
    JSON.stringify({
      state: {
        analytics_storage: 'granted',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
      },
      timestamp: Date.now(),
    }),
  )}; path=/`;
}

describe('canonical analytics event propagation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete (window as Partial<Window>).gtag;
    window.dataLayer = [];
    document.cookie = 'mythoria_consent=; Max-Age=0; path=/';
    document.cookie = 'mythoria_intent_context=; Max-Age=0; path=/';
    clearGoogleAnalyticsContextCache();
    window.history.replaceState(null, '', '/en-US');
    process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN = window.location.origin;
    process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID = 'G-TEST123';
    const tag = document.createElement('script');
    tag.id = 'mythoria-audit-google-tag';
    document.head.append(tag);
    grantAnalyticsConsent();
  });

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN;
    delete process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID;
    document.getElementById('mythoria-audit-google-tag')?.remove();
  });

  it('measures Trustpilot only with analytics consent and strips page and intent context', () => {
    const gtag = jest.fn();
    window.gtag = gtag;
    document.cookie = 'mythoria_consent=; Max-Age=0; path=/';
    expect(trackTrustpilot('trustpilot_section_view', 'community', 'pt-PT')).toBe(false);
    expect(gtag).not.toHaveBeenCalled();
    grantAnalyticsConsent();
    window.history.replaceState(null, '', '/pt-PT?intent=christmas');
    expect(trackTrustpilot('trustpilot_profile_click', 'footer', 'pt-PT')).toBe(true);
    expect(gtag).toHaveBeenCalledWith(
      'event',
      'trustpilot_profile_click',
      expect.objectContaining({
        placement: 'footer',
        locale: 'pt-PT',
        page_location: window.location.origin,
        page_referrer: '',
      }),
    );
    expect(gtag.mock.calls[0][2]).not.toHaveProperty('primary_intent');
    window.history.replaceState(null, '', '/pt-PT/s/private-sentinel/edit');
    expect(trackTrustpilot('trustpilot_profile_click', 'footer', 'pt-PT')).toBe(false);
    expect(gtag).toHaveBeenCalledTimes(1);
  });

  it('does not queue diagnostic events before consent or on private navigation', () => {
    window.gtag = jest.fn();
    document.cookie = 'mythoria_consent=; Max-Age=0; path=/';
    expect(trackEvent('landing_cta_click', { cta_placement: 'hero' })).toBe(false);
    grantAnalyticsConsent();
    window.history.replaceState(null, '', '/en-US/s/private-sentinel/edit');
    expect(trackEvent('landing_cta_click')).toBe(false);
    expect(window.gtag).not.toHaveBeenCalled();
  });

  it('uses only a fixed page envelope and bounded parameters in the isolated stream', () => {
    window.gtag = jest.fn();
    document.title = 'private-title-sentinel';
    trackEvent('landing_cta_click', {
      cta_placement: 'hero',
      cta_destination: '/en-US/s/private-sentinel',
      page_title: 'private-title-sentinel',
      page_referrer: 'private-referrer-sentinel',
      gclid: 'private-click-sentinel',
    });
    expect(window.gtag).toHaveBeenCalledWith('event', 'landing_cta_click', {
      cta_placement: 'hero',
      page_title: 'Mythoria',
      page_location: window.location.origin + '/en-US',
      page_referrer: '',
      send_to: 'G-TEST123',
    });
  });

  it('leaves auth events to the server even when the browser has consent', () => {
    window.gtag = jest.fn();
    expect(trackEvent('login', { user_id: 'clerk-synthetic-sentinel', method: 'google' })).toBe(
      false,
    );
    expect(trackEvent('sign_up_started')).toBe(false);
    expect(trackEvent('sign_up', { method: 'unknown' })).toBe(false);
    expect(window.gtag).not.toHaveBeenCalled();
  });

  it('leaves payment conversions to the server even when the browser has consent', () => {
    const gtag = jest.fn();
    window.gtag = gtag;
    expect(trackEvent('begin_checkout', { ...checkout })).toBe(false);
    expect(trackEvent('purchase', { ...checkout })).toBe(false);
    expect(trackEvent('refund', { ...checkout })).toBe(false);
    expect(gtag).not.toHaveBeenCalled();
  });

  it('uses unified story step events with step_number', () => {
    const gtag = jest.fn();
    window.gtag = gtag;
    trackStoryCreation.stepCompleted({ step: 3, story_id: 'story-1' });
    expect(gtag).toHaveBeenCalledWith(
      'event',
      'story_step_completed',
      expect.objectContaining({ step_number: 3 }),
    );
    expect(gtag.mock.calls[0][2]).not.toHaveProperty('step');
    expect(gtag.mock.calls[0][2]).not.toHaveProperty('story_id');
  });

  it('captures genuine GA identifiers only with analytics consent', async () => {
    document.cookie = `mythoria_consent=${encodeURIComponent(
      JSON.stringify({
        state: {
          analytics_storage: 'granted',
          ad_storage: 'denied',
          ad_user_data: 'denied',
          ad_personalization: 'denied',
        },
        timestamp: Date.now(),
      }),
    )}; path=/`;
    document.cookie = `mythoria_intent_context=${encodeURIComponent(
      JSON.stringify({ intent: 'grandparents' }),
    )}; path=/`;
    window.gtag = jest.fn((...args: unknown[]) => {
      if (args[0] !== 'get') return;
      const callback = args[3] as (value: unknown) => void;
      callback(args[2] === 'client_id' ? '123.456' : '1712345678');
    });

    startEngagementInterval();
    await expect(getGoogleAnalyticsContext()).resolves.toEqual({
      clientId: '123.456',
      sessionId: 1712345678,
      primaryIntent: 'grandparents',
      pageLocation: window.location.origin + '/en-US',
      engagementTimeMsec: expect.any(Number),
      consent: {
        analyticsStorage: 'granted',
        adUserData: 'denied',
        adPersonalization: 'denied',
      },
    });
  });

  it('waits for delayed frame startup inside the checkout budget', async () => {
    const pending = getGoogleAnalyticsContext({ timeoutMs: 750, forceRefresh: true });
    window.gtag = jest.fn((...args: unknown[]) => {
      (args[3] as (value: unknown) => void)(args[2] === 'client_id' ? '123.456' : 1712345678);
    });
    window.dispatchEvent(new Event('mythoria:analytics-tag-ready'));
    await expect(pending).resolves.toMatchObject({ sessionId: 1712345678 });
  });

  it('retries a partial pair and never caches the missing session', async () => {
    grantAnalyticsConsent();
    let ready = false;
    window.gtag = jest.fn((...args: unknown[]) => {
      (args[3] as (value: unknown) => void)(
        args[2] === 'client_id' ? '123.456' : ready ? 1712345678 : undefined,
      );
    });
    await expect(getGoogleAnalyticsContext(40)).resolves.toBeUndefined();
    ready = true;
    await expect(getGoogleAnalyticsContext()).resolves.toMatchObject({ sessionId: 1712345678 });
  });
  it('allows a longer concurrent action to finish after a short lookup expires', async () => {
    grantAnalyticsConsent();
    let ready = false;
    window.gtag = jest.fn((...args: unknown[]) => {
      (args[3] as (value: unknown) => void)(
        args[2] === 'client_id' ? '123.456' : ready ? 1712345678 : undefined,
      );
    });
    const short = getGoogleAnalyticsContext(40);
    const long = getGoogleAnalyticsContext(750);
    await expect(short).resolves.toBeUndefined();
    ready = true;
    await expect(long).resolves.toMatchObject({ sessionId: 1712345678 });
  });
  it('retries for more than one second while Google Tag initializes', async () => {
    jest.useFakeTimers();
    document.cookie = `mythoria_consent=${encodeURIComponent(
      JSON.stringify({
        state: {
          analytics_storage: 'granted',
          ad_storage: 'denied',
          ad_user_data: 'denied',
          ad_personalization: 'denied',
        },
        timestamp: Date.now(),
      }),
    )}; path=/`;
    let clientAttempts = 0;
    window.gtag = jest.fn((...args: unknown[]) => {
      if (args[0] !== 'get') return;
      const field = args[2];
      const callback = args[3] as (value: unknown) => void;
      if (field === 'client_id') clientAttempts += 1;
      callback(clientAttempts >= 5 ? (field === 'client_id' ? '987.654' : 1712345000) : undefined);
    });

    const context = getGoogleAnalyticsContext({ timeoutMs: 5_000 });
    await jest.advanceTimersByTimeAsync(3_000);
    await expect(context).resolves.toMatchObject({ clientId: '987.654' });
    expect(clientAttempts).toBeGreaterThanOrEqual(5);
    jest.useRealTimers();
  });

  it('shares one context resolution between concurrent callers', async () => {
    document.cookie = `mythoria_consent=${encodeURIComponent(
      JSON.stringify({
        state: {
          analytics_storage: 'granted',
          ad_storage: 'denied',
          ad_user_data: 'denied',
          ad_personalization: 'denied',
        },
        timestamp: Date.now(),
      }),
    )}; path=/`;
    window.gtag = jest.fn((...args: unknown[]) => {
      if (args[0] !== 'get') return;
      const callback = args[3] as (value: unknown) => void;
      callback(args[2] === 'client_id' ? '123.456' : 1712345678);
    });

    const [left, right] = await Promise.all([
      getGoogleAnalyticsContext(),
      getGoogleAnalyticsContext(),
    ]);
    expect(left).toEqual(right);
    expect(window.gtag).toHaveBeenCalledTimes(2);
  });
});
