import { devices, expect, test } from './support/fixtures';

test.use({ ...devices['Pixel 7'] });

const auditOrigin = process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN;
const measurementId = process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID;
const productionMeasurementId = 'G-86D0QFW197';
const vendorHost =
  /(^|\.)(google-analytics\.com|googletagmanager\.com|googleadservices\.com|doubleclick\.net|googlesyndication\.com)$/;

function decodeLayers(value: string): string {
  for (let depth = 0; depth < 5; depth++) {
    try {
      const decoded = decodeURIComponent(value.replace(/\+/g, ' '));
      if (decoded === value) break;
      value = decoded;
    } catch {
      break;
    }
  }
  return value;
}

test('inspects actual Google requests on the isolated audit stream', async ({
  page,
  context,
  baseURL,
}) => {
  let isolatedOrigin = false;
  let loopbackFixture = false;
  try {
    const configured = new URL(auditOrigin || '');
    isolatedOrigin =
      configured.origin === auditOrigin &&
      configured.origin === new URL(baseURL || '').origin &&
      !['mythoria.pt', 'www.mythoria.pt'].includes(configured.hostname) &&
      (configured.protocol === 'https:' ||
        ['localhost', '127.0.0.1'].includes(configured.hostname));
    loopbackFixture = ['localhost', '127.0.0.1'].includes(configured.hostname);
  } catch {
    isolatedOrigin = false;
  }
  test.skip(
    process.env.RUN_ANALYTICS_NETWORK_AUDIT !== '1' ||
      (process.env.PLAYWRIGHT_CLERK_FIXTURE === '1' && !loopbackFixture) ||
      !isolatedOrigin ||
      !measurementId ||
      !/^G-[A-Z0-9]+$/.test(measurementId) ||
      measurementId === productionMeasurementId,
    'Requires an approved isolated audit deployment and a separate test stream.',
  );
  test.setTimeout(95_000);

  const sentinels = {
    route: 'audit-private-route-7f4b5a',
    query: 'audit-private-query-7f4b5a',
    title: 'audit-private-title-7f4b5a',
    referrer: 'audit-private-referrer-7f4b5a',
    outbound: 'audit-private-outbound-7f4b5a',
  };
  const returnPath = `/en-US/s/${sentinels.route}?token=${sentinels.query}`;
  const collected: Array<{ url: string; payload: string; allowed: boolean }> = [];
  const collectionResponses: number[] = [];
  const acceptedViews: string[] = [];
  const frameResponses: number[] = [];
  const views: string[] = [];
  const identities: Array<{ client: string | null; session: string | null }> = [];
  const enriched: boolean[] = [];
  const loaderResponses: number[] = [];
  const diagnostics = new Set<string>();
  page.on('console', (message) => {
    for (const fragment of [
      'sandbox',
      'Content Security Policy',
      'CORS',
      'ERR_',
      'SecurityError',
      'blocked',
      'cookie',
    ]) {
      if (message.text().includes(fragment)) diagnostics.add(fragment);
    }
  });
  page.on('pageerror', (error) => diagnostics.add(error.name));
  test.info().annotations.push({ type: 'stream', description: 'Isolated GA4 only' });
  context.on('response', (response) => {
    const url = new URL(response.url());
    if (
      url.pathname === '/api/analytics/attribution' &&
      response.ok() &&
      response.request().method() === 'POST'
    ) {
      const analytics = response.request().postDataJSON()?.analyticsContext;
      if (analytics)
        enriched.push(/^\d+\.\d+$/.test(analytics.clientId) && analytics.sessionId > 0);
    }
    if (url.pathname === '/api/analytics/frame') frameResponses.push(response.status());
    if (url.pathname === '/gtag/js') loaderResponses.push(response.status());
    if (
      /(^|\.)google-analytics\.com$/.test(url.hostname) &&
      url.pathname === '/g/collect' &&
      url.searchParams.get('tid') === measurementId
    ) {
      collectionResponses.push(response.status());
      const location = url.searchParams.get('dl');
      if (response.ok() && url.searchParams.get('en') === 'page_view' && location)
        acceptedViews.push(new URL(location).pathname);
    }
  });

  // Guard every page and popup before navigation. Only the specified audit stream may leave
  // the browser; an unexpected vendor request is recorded and aborted, never sent to production.
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const isVendor =
      vendorHost.test(url.hostname) ||
      ['bzr.openai.com', 'bzrcdn.openai.com'].includes(url.hostname);
    if (!isVendor) {
      if (
        url.origin === auditOrigin ||
        (url.origin === process.env.ANALYTICS_AUDIT_FRAME_ORIGIN &&
          url.pathname === '/api/analytics/frame' &&
          !url.search) ||
        (loopbackFixture &&
          process.env.PLAYWRIGHT_CLERK_FIXTURE === '1' &&
          url.origin === 'https://clerk.fixture.invalid')
      )
        await route.fallback();
      else await route.abort();
      return;
    }
    const payload = [request.url(), request.postData() || '', request.headers().referer || ''].join(
      '\n',
    );
    const stream = url.searchParams.get('tid') || url.searchParams.get('id');
    if (url.pathname === '/g/collect') {
      const location = url.searchParams.get('dl') || '';
      const pagePath = location.startsWith(auditOrigin + '/')
        ? new URL(location).pathname
        : 'other-origin';
      if (url.searchParams.get('en') === 'page_view') {
        views.push(pagePath);
        identities.push({
          client: url.searchParams.get('cid'),
          session: url.searchParams.get('sid'),
        });
      }
      console.info('GA audit hit', {
        event: url.searchParams.get('en'),
        path: pagePath,
        technical: location.includes('/api/analytics/frame'),
        debug: url.searchParams.has('_dbg'),
      });
    }
    const allowed =
      !Object.values(sentinels).some((value) => decodeLayers(payload).includes(value)) &&
      !decodeLayers(payload).includes('/api/analytics/frame') &&
      url.protocol === 'https:' &&
      !decodeLayers(payload).includes(productionMeasurementId) &&
      stream === measurementId &&
      ((url.hostname === 'www.googletagmanager.com' &&
        ['/gtag/js', '/gtag/destination'].includes(url.pathname)) ||
        (/(^|\.)google-analytics\.com$/.test(url.hostname) && url.pathname === '/g/collect'));
    if (!allowed) {
      const decoded = decodeLayers(payload);
      console.warn('Blocked audit request', {
        destination: url.hostname,
        endpoint: ['/gtag/js', '/gtag/destination', '/g/collect'].includes(url.pathname)
          ? url.pathname
          : 'other',
        production: decoded.includes(productionMeasurementId),
        expectedStream: stream === measurementId,
        privateSentinel: Object.values(sentinels).some((value) => decoded.includes(value)),
        framePath: decoded.includes('/api/analytics/frame'),
        authReference: /auth_ref|signup_ref|redirect_url/.test(decoded),
      });
    }
    collected.push({ url: request.url(), payload, allowed });
    if (allowed) await route.continue();
    else await route.abort();
  });

  const collectCount = () =>
    collected.filter(({ url, allowed }) => allowed && new URL(url).pathname === '/g/collect')
      .length;
  await context.clearCookies();
  await page.goto(
    `/en-US?token=${sentinels.query}&redirect_url=${encodeURIComponent(returnPath)}`,
    {
      referer: `https://audit-referrer.invalid/${sentinels.referrer}`,
    },
  );
  expect(collected).toHaveLength(0);
  await page.getByRole('button', { name: /customize/i }).click();
  await page
    .getByRole('dialog')
    .getByRole('checkbox', { name: /^Analytics\b/i })
    .check();
  await page.getByRole('button', { name: /save preferences/i }).click();
  expect(collected).toHaveLength(0);
  await page.goto(
    '/en-US?utm_source=google&utm_medium=cpc&utm_campaign=romance&utm_term=' + sentinels.query,
  );
  await expect
    .poll(collectCount, { timeout: 15000 })
    .toBeGreaterThan(0)
    .catch(async (error) => {
      console.info('Audit-only bootstrap counts', {
        frameResponses,
        loaderResponses,
        attempts: collected.length,
        diagnostics: [...diagnostics],
        frames: await page.locator('#mythoria-audit-google-tag').count(),
        bridge: await page.evaluate(() => typeof window.gtag),
      });
      throw error;
    });
  await expect
    .poll(() => collectionResponses.some((status) => status >= 200 && status < 300))
    .toBe(true);
  expect(
    collected.some(({ url, allowed }) => allowed && new URL(url).pathname === '/gtag/js'),
  ).toBe(true);

  const firstView = collected.find(
    (hit) => new URL(hit.url).searchParams.get('en') === 'page_view',
  );
  const firstParams = new URL(firstView!.url).searchParams;
  expect([firstParams.get('cs'), firstParams.get('cm'), firstParams.get('cn')]).toEqual([
    'google',
    'cpc',
    'romance',
  ]);
  await page.evaluate(
    ({ title, outbound, returnPath }) => {
      document.title = title;
      const link = document.createElement('a');
      link.href = `https://audit-share.invalid/${outbound}?return=${encodeURIComponent(encodeURIComponent(returnPath))}`;
      link.target = '_blank';
      link.rel = 'noreferrer';
      link.textContent = 'Synthetic outbound share';
      document.body.append(link);
    },
    { title: sentinels.title, outbound: sentinels.outbound, returnPath },
  );
  await page.getByRole('link', { name: 'Synthetic outbound share' }).click();
  // Exercise history changes in the very same document as the loaded tag.
  await page.evaluate(({ route, query }) => {
    history.pushState(null, '', '/en-US?token=' + query);
    history.replaceState(null, '', '/en-US/s/' + route + '#' + query);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, sentinels);
  await expect(page.locator('#mythoria-audit-google-tag')).toHaveCount(0);
  await page.goBack();
  await page.goto(
    `/en-US/sign-in?redirect_url=${encodeURIComponent(encodeURIComponent(returnPath))}`,
  );
  await page.reload();
  await page.goBack();
  await page.goto(`/en-US/s/${sentinels.route}/edit?token=${sentinels.query}`);
  await page.goto('/en-US/termsAndConditions');
  await page
    .getByRole('button', { name: /manage cookie settings/i })
    .first()
    .click();
  await page
    .getByRole('dialog')
    .getByRole('checkbox', { name: /^Analytics\b/i })
    .uncheck();
  await page.getByRole('button', { name: /save preferences/i }).click();
  await page.waitForTimeout(1_500);
  const afterWithdrawal = collected.length;
  await page.goto(`/en-US/pricing?token=${sentinels.query}`);
  await page.reload();
  await page.waitForTimeout(1_500);
  expect(collected).toHaveLength(afterWithdrawal);

  await page.goto('/en-US/termsAndConditions');
  await page
    .getByRole('button', { name: /manage cookie settings/i })
    .first()
    .click();
  const beforeRegrant = collectCount();
  await page
    .getByRole('dialog')
    .getByRole('checkbox', { name: /^Analytics\b/i })
    .check();
  await page.getByRole('button', { name: /save preferences/i }).click();
  await expect
    .poll(collectCount, { timeout: 15000 })
    .toBeGreaterThan(beforeRegrant)
    .catch(async (error) => {
      console.info('Audit-only regrant counts', {
        frameResponses,
        loaderResponses,
        attempts: collected.length,
        diagnostics: [...diagnostics],
        enriched,
        frames: await page.locator('#mythoria-audit-google-tag').count(),
        bridge: await page.evaluate(() => typeof window.gtag),
      });
      throw error;
    });
  await expect
    .poll(() => acceptedViews.includes('/en-US/termsAndConditions'), { timeout: 10000 })
    .toBe(true);
  await page.goto('/en-US/pricing');
  await expect.poll(() => views.includes('/en-US/pricing'), { timeout: 10000 }).toBe(true);
  await expect.poll(() => acceptedViews.includes('/en-US/pricing'), { timeout: 10000 }).toBe(true);
  await page.waitForTimeout(1_500);
  expect(views.filter((path) => path === '/en-US/pricing')).toHaveLength(1);
  expect(enriched).toContain(true);
  const fresh = identities[views.lastIndexOf('/en-US/termsAndConditions')];
  const pricing = identities[views.lastIndexOf('/en-US/pricing')];
  expect(fresh).toBeDefined();
  expect(fresh.client !== identities[0].client, 'A regrant must not revive the old client').toBe(
    true,
  );
  expect(
    fresh.client === pricing.client && fresh.session === pricing.session,
    'Same-grant navigation must retain the session',
  ).toBe(true);

  // Keep the original pricing tab open during a complete reset in a second tab.
  const other = await context.newPage();
  await other.goto('/en-US/termsAndConditions');
  await other
    .getByRole('button', { name: /manage cookie settings/i })
    .first()
    .click();
  await other
    .getByRole('dialog')
    .getByRole('checkbox', { name: /^Analytics\b/i })
    .uncheck();
  await other.getByRole('button', { name: /save preferences/i }).click();
  await expect(page.locator('#mythoria-audit-google-tag')).toHaveCount(0);
  expect(await page.evaluate(() => typeof window.gtag)).toBe('undefined');
  const before = views.length;
  const pricingHits = () => acceptedViews.filter((path) => path === '/en-US/pricing').length;
  const beforeRotation = pricingHits();
  await other
    .getByRole('button', { name: /manage cookie settings/i })
    .first()
    .click();
  await other
    .getByRole('dialog')
    .getByRole('checkbox', { name: /^Analytics\b/i })
    .check();
  await other.getByRole('button', { name: /save preferences/i }).click();
  await expect
    .poll(() => views.slice(before).includes('/en-US/pricing'), { timeout: 15000 })
    .toBe(true);
  const rotated = identities[views.lastIndexOf('/en-US/pricing')];
  expect(Boolean(rotated.client && rotated.client !== pricing.client)).toBe(true);
  await expect.poll(pricingHits, { timeout: 10000 }).toBeGreaterThan(beforeRotation);
  await other.close();
  if (loopbackFixture && process.env.PLAYWRIGHT_CLERK_FIXTURE === '1') {
    // New synthetic visitor: never attach checkout evidence to a withdrawn grant.
    await page.goto('about:blank');
    await context.clearCookies();
    await page.goto('/en-US?token=' + sentinels.query);
    await page.getByRole('button', { name: /customize/i }).click();
    await page
      .getByRole('dialog')
      .getByRole('checkbox', { name: /^Analytics\b/i })
      .check();
    await page.getByRole('button', { name: /save preferences/i }).click();
    const start = views.length;
    const beforeCampaign = pricingHits();
    await page.goto(
      '/en-US/pricing?utm_source=google&utm_medium=cpc&utm_campaign=SEA_PT_LivrosPersonalizados_Search_NonBrand_202607&gclid=' +
        sentinels.query,
    );
    await expect
      .poll(() => views.slice(start).includes('/en-US/pricing'), { timeout: 15000 })
      .toBe(true);
    const visitor = identities[views.lastIndexOf('/en-US/pricing')];
    await expect.poll(pricingHits, { timeout: 10000 }).toBeGreaterThan(beforeCampaign);
    const { Client } = await import('pg');
    const dbUrl = new URL(process.env.DATABASE_URL!);
    if (dbUrl.hostname !== '127.0.0.1' || dbUrl.pathname !== '/mythoria_playwright')
      throw Error('Fixture database required');
    const db = new Client({ connectionString: dbUrl.href });
    await db.connect();
    try {
      await expect
        .poll(
          async () => {
            const receipt = (await context.cookies()).find(
              (c) => c.name === 'mythoria_attribution' && c.httpOnly,
            );
            if (!receipt) return false;
            const result = await db.query(
              "SELECT 1 FROM analytics_attributions WHERE attribution_id=$1 AND client_id=$2 AND session_id=$3 AND revoked_at IS NULL AND utm_source='google' AND utm_medium='cpc' AND utm_campaign='SEA_PT_LivrosPersonalizados_Search_NonBrand_202607' AND gclid IS NULL",
              [receipt.value, visitor.client, visitor.session],
            );
            return result.rowCount === 1;
          },
          { timeout: 10000 },
        )
        .toBe(true);

      // A login entry prepares context without claiming registration intent.
      await page.locator('a[href="/en-US/sign-in"]:visible').first().click();
      await expect(page).toHaveURL(/\/en-US\/sign-in\?.*auth_ref=/);
      const reference = new URL(page.url()).searchParams.get('auth_ref');
      const startCount = async () =>
        (
          await db.query(
            'SELECT 1 FROM analytics_outbox WHERE dedupe_key=$1 AND client_id=$2 AND session_id=$3',
            ['sign_up_started:' + reference, visitor.client, visitor.session],
          )
        ).rowCount;
      expect(await startCount()).toBe(0);
      await page.locator('a[href^="/en-US/sign-up?"]:visible').first().click();
      await expect(page).toHaveURL(/\/en-US\/sign-up\?/);
      await expect.poll(startCount).toBe(1);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('#mythoria-audit-google-tag')).toHaveCount(0);
      expect(await startCount()).toBe(1);
      expect(collected.some(({ payload }) => decodeLayers(payload).includes(reference!))).toBe(
        false,
      );
    } finally {
      await db.end();
    }
  }
  const hits = collected.filter(({ url }) => new URL(url).pathname === '/g/collect');
  expect(hits.length).toBeGreaterThan(0);
  for (const { url } of hits) {
    const params = new URL(url).searchParams;
    expect(params.get('cid')).toMatch(/^\d+\.\d+$/);
    expect(params.get('sid')).toMatch(/^[1-9]\d*$/);
  }

  for (const { payload, allowed } of collected) {
    expect(allowed, 'Unexpected vendor request was blocked').toBe(true);
    for (const sentinel of Object.values(sentinels)) {
      expect(
        decodeLayers(payload).includes(sentinel),
        'Synthetic private value reached a vendor request',
      ).toBe(false);
    }
  }
});
