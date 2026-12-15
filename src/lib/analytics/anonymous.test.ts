import { anonymousRequestSurface, eligibleAnonymousDocument } from './anonymous';

describe('anonymous request counters', () => {
  it.each([
    ['/', undefined],
    ['/en-US', 'home'],
    ['/pt-PT/lp', 'landing'],
    ['/en-US/lp/arbitrary-landing-sentinel', undefined],
    ['/pt-PT/campaign/sports-teams', 'campaign_sports-teams'],
    ['/de-DE/campaign/private-sentinel', undefined],
    ['/pt-PT/s/private-sentinel/edit', 'reader'],
    ['/en-US/stories/read/private-sentinel/chapter/2', 'reader'],
    ['/pt-PT/tell-your-story/step-2', 'creation'],
    ['/fr-FR/sign-in/auth-sentinel', 'auth'],
    ['/es-ES/pricing', 'pricing'],
    ['/es-ES/buy-credits', 'checkout'],
    ['/es-ES/payment-return', undefined],
    ['/de-DE/unknown-private-path-sentinel', undefined],
    ['/api/private-sentinel', undefined],
  ])('maps %s only to its bounded route class', (route, surface) => {
    expect(anonymousRequestSurface(route)).toBe(surface);
  });

  it('excludes known bots, processor probes, assets and speculative navigations', () => {
    const compatible = { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' };
    expect(eligibleAnonymousDocument(new Headers(compatible))).toBe(true);
    for (const headers of [
      {},
      { ...compatible, 'sec-fetch-dest': 'image' },
      { ...compatible, 'user-agent': 'Googlebot/2.1' },
      { ...compatible, 'sec-purpose': 'prefetch;anonymous-client-ip' },
      { ...compatible, 'next-router-prefetch': '1' },
      { ...compatible, rsc: '1' },
    ]) {
      expect(eligibleAnonymousDocument(new Headers(headers))).toBe(false);
    }
  });
});
