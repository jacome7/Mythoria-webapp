import {
  canMeasureGaPage,
  canLoadAuditBrowserTag,
  redactedPageParams,
  sanitizeAnalyticsPageUrl,
  sanitizeAnalyticsPathname,
  sanitizeVendorPublicPath,
} from './page-context';

describe('analytics page context privacy boundary', () => {
  it('allows only known intents and fixed funnel paths in isolated GA, not the Ads pixel', () => {
    for (const route of [
      '/pt-PT?intent=kids_adventures',
      '/pt-PT/buy-credits',
      '/en-US/tell-your-story/step-3',
    ]) {
      const url = new URL(route, 'https://mythoria.pt');
      expect(canMeasureGaPage(url, '')).toBe(true);
      expect(canLoadAuditBrowserTag(url, '')).toBe(false);
    }
    for (const route of [
      '/pt-PT?intent=private-token',
      '/pt-PT?intent=romance&token=test',
      '/pt-PT/buy-credits?session_id=test',
      '/en-US/sign-in',
      '/pt-PT/s/test',
      '/pt-PT/profile',
      '/en-US/tell-your-story/step-5#private',
    ]) {
      expect(canMeasureGaPage(new URL(route, 'https://mythoria.pt'), '')).toBe(false);
    }
  });
  it('removes query strings and redacts private path identifiers', () => {
    expect(
      sanitizeAnalyticsPageUrl(
        'https://mythoria.pt/en-US/stories/00000000-0000-4000-8000-000000000001?gclid=secret',
      ),
    ).toBe('https://mythoria.pt/en-US/stories/:id');
    expect(sanitizeAnalyticsPathname('/en-US/s/private-share-token')).toBe('/en-US/s/:token');
  });

  it('rejects cross-origin, malformed, and oversized page values', () => {
    expect(sanitizeAnalyticsPageUrl('https://external.example/private')).toBeUndefined();
    expect(sanitizeAnalyticsPageUrl('not-a-url')).toBeUndefined();
    expect(sanitizeAnalyticsPathname(`/${'x'.repeat(200)}`)).toBeUndefined();
  });

  it('limits signup landing context to real public routes without callback data', () => {
    expect(sanitizeVendorPublicPath('/de-DE/campaign/sports-teams')).toBe(
      '/de-DE/campaign/sports-teams',
    );
    for (const pathname of [
      '/pt-PT/sign-up',
      '/pt-PT/sign-up/oauth-callback',
      '/pt-PT/pricing?return=my-private-route',
      '/pt-PT/lp/:landing',
      '/de-DE/campaign/private-key',
      '/pt-PT/buy-credits',
      '/pt-PT/p/private-story',
    ])
      expect(sanitizeVendorPublicPath(pathname)).toBeUndefined();
  });

  it('redacts survey bearer tokens but keeps the reward route readable', () => {
    const token = 'AbCdEfGhIjKlMnOpQrStUv.0123456789abcdefghijkl';
    expect(sanitizeAnalyticsPathname(`/en-US/survey/${token}`)).toBe('/en-US/survey/:token');
    expect(sanitizeAnalyticsPathname(`/pt-PT/survey/${token}/`)).toBe('/pt-PT/survey/:token');
    expect(
      sanitizeAnalyticsPathname('/en-US/survey/reward/00000000-0000-4000-8000-000000000001'),
    ).toBe('/en-US/survey/reward/:id');
    expect(sanitizeAnalyticsPathname('/en-US/survey/reward/not-a-uuid')).toBe(
      '/en-US/survey/reward/:id',
    );
    expect(sanitizeAnalyticsPageUrl(`https://mythoria.pt/fr-FR/survey/${token}?x=1`)).toBe(
      'https://mythoria.pt/fr-FR/survey/:token',
    );
    expect(sanitizeAnalyticsPathname('/en-US/surveys-info')).toBeUndefined();
  });

  it('builds redacted page params for events fired on credential-bearing pages', () => {
    const params = redactedPageParams('/en-US/survey/:token');
    expect(params.page_path).toBe('/en-US/survey/:token');
    expect(params.page_location.endsWith('/en-US/survey/:token')).toBe(true);
  });
});

describe('Biographer bearer credential redaction', () => {
  it('removes invitation and private return credentials from analytics URLs', () => {
    const token = 'A'.repeat(43);
    for (const route of ['invite', 'resume']) {
      expect(sanitizeAnalyticsPathname(`/en-US/biographer/${route}/${token}`)).toBe(
        '/en-US/biographer',
      );
      expect(
        sanitizeAnalyticsPageUrl(
          `https://mythoria.pt/pt-PT/biographer/${route}/${token}?tracking=1`,
        ),
      ).toBe('https://mythoria.pt/pt-PT/biographer');
    }
  });
});
