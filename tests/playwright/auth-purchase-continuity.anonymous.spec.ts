import { readFileSync } from 'node:fs';
import { expect, test, type Page } from './support/fixtures';

// Run with SKIP_AUTH_SETUP=1 and a local server. Never uses the saved authenticated state.
test.use({
  viewport: { width: 402, height: 874 },
  storageState: { cookies: [], origins: [] },
  serviceWorkers: 'block',
});
test.describe.configure({ mode: 'serial' });

const romances = [
  ['pt-PT', 'livro-personalizado-para-casais'],
  ['en-US', 'personalized-book-for-couples'],
  ['es-ES', 'libro-personalizado-para-parejas'],
  ['fr-FR', 'livre-personnalise-pour-couples'],
] as const;
const locales = ['pt-PT', 'en-US', 'es-ES', 'fr-FR', 'de-DE'];

async function installReadOnlyRoutes(page: Page) {
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
      await route.fulfill({ status: 204 });
      return;
    }
    if (/google-analytics\.com|googletagmanager\.com|doubleclick\.net/.test(url.hostname)) {
      await route.abort();
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      await route.fulfill({ status: 200, json: { success: true, data: [], faqs: [], items: [] } });
      return;
    }
    await route.continue();
  });
}

async function dismissConsent(page: Page) {
  const button = page
    .getByRole('button', {
      name: /recusar opcionais|reject optional|rechazar opcionales|refuser les optionnels|optionale.*ablehnen|alle ablehnen|rejeitar todos/i,
    })
    .first();
  if (await button.isVisible()) await button.click();
}

test.beforeEach(async ({ page, baseURL }) => {
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    throw new Error(
      'Continuity smoke requires a local server; live origins are deliberately rejected.',
    );
  }
  await installReadOnlyRoutes(page);
});

for (const [locale, slug] of romances) {
  test(`${locale}: mobile landing goes straight to signup with story context`, async ({ page }) => {
    await page.goto(`/${locale}/lp/${slug}?utm_source=fixture&ref=fixture-partner`, {
      waitUntil: 'domcontentloaded',
    });
    const primary = page.locator('#landing-page-hero [data-cta-placement="hero_primary"]');
    await expect(primary).toHaveAttribute('href', new RegExp(`^/${locale}/sign-up\\?redirect=`), {
      timeout: 30000,
    });
    const destination = new URL((await primary.getAttribute('href'))!, page.url());
    const returned = new URL(destination.searchParams.get('redirect')!, page.url());
    expect(returned.pathname).toBe(`/${locale}/tell-your-story/step-1`);
    expect(returned.searchParams.get('landingSlug')).toBe(slug);
    expect(returned.searchParams.get('primaryIntent')).toBe('romance');
    expect(returned.searchParams.get('ref')).toBe('fixture-partner');
    await expect(
      page.locator('#landing-page-top [data-cta-placement="final_primary"]'),
    ).toHaveAttribute('href', destination.pathname + destination.search);
    await dismissConsent(page);
    await primary.click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/sign-up\\?`));
    await expect(page.locator('body')).not.toContainText('Ups!');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
  });
}

for (const locale of locales) {
  test(`${locale}: a legacy package link reaches current pricing on mobile`, async ({ page }) => {
    const legacy = `/${locale}/buy-credits?package=2`;
    const { DirectPayments: copy } = JSON.parse(
      readFileSync(`src/messages/${locale}/DirectPayments.json`, 'utf8'),
    );
    await page.goto(legacy, { waitUntil: 'domcontentloaded' });
    const pricing = page.getByRole('link', { name: copy.viewPrices, exact: true });
    await expect(pricing).toBeVisible({ timeout: 30000 });
    await expect(pricing).toHaveAttribute('href', `/${locale}/pricing`);
    await expect(page.locator('main a[href*="sign-up"]')).toHaveCount(0);
    await dismissConsent(page);
    await pricing.click();
    await expect(page).toHaveURL((url) => url.pathname === `/${locale}/pricing` && !url.search);
    await expect(page.getByRole('link', { name: copy.pricing.create, exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    ).toBeLessThanOrEqual(1);
  });
}
