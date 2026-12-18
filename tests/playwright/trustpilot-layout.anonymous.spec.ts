import { test, expect } from './support/fixtures';
import {
  TRUSTPILOT_REVIEW_COUNT,
  TRUSTPILOT_SCORE,
  trustpilotRatingLabelKey,
} from '../../src/lib/trustpilot/public-rating';
import en from '../../src/messages/en-US/Trustpilot.json';
import pt from '../../src/messages/pt-PT/Trustpilot.json';
import de from '../../src/messages/de-DE/Trustpilot.json';
import deHome from '../../src/messages/de-DE/HomePage.json';
import es from '../../src/messages/es-ES/Trustpilot.json';
import fr from '../../src/messages/fr-FR/Trustpilot.json';

import enConsent from '../../src/messages/en-US/CookieConsent.json';
import frConsent from '../../src/messages/fr-FR/CookieConsent.json';
import deConsent from '../../src/messages/de-DE/CookieConsent.json';
import esConsent from '../../src/messages/es-ES/CookieConsent.json';
import ptConsent from '../../src/messages/pt-PT/CookieConsent.json';
const cookies = {
  'en-US': enConsent,
  'pt-PT': ptConsent,
  'fr-FR': frConsent,
  'es-ES': esConsent,
  'de-DE': deConsent,
};
const established = process.env.TRUSTPILOT_ESTABLISHED_PROFILE === 'true';
test.skip(process.env.TRUSTPILOT_HOMEPAGE_ENABLED === 'false', 'Review section disabled');
for (const [locale, copy, host, width, intent] of [
  ['pt-PT', pt, 'pt', 360, '?intent=christmas'],
  ['en-US', en, 'www', 1280, ''],
  ['fr-FR', fr, 'fr', 768, '?intent=sports_teams'],
  ['es-ES', es, 'es', 390, ''],
  ['de-DE', de, 'de', 360, '?intent=sports_teams'],
] as const) {
  test(`review panel fits at ${width}px in ${locale}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const requests: string[] = [];
    await page.route(
      (url) => url.hostname.endsWith('.trustpilot.com'),
      (route) => {
        requests.push(route.request().url());
        return route.abort();
      },
    );
    await page.route(
      (url) => url.pathname === '/api/stories' && url.searchParams.get('action') === 'count',
      (route) => route.fulfill({ json: { count: 37 } }),
    );
    await page.goto('/' + locale + intent, { waitUntil: 'domcontentloaded' });
    const { rejectAll } = cookies[locale];
    await page.getByRole('button', { name: rejectAll }).click();
    const section = page.getByRole('region', {
      name: copy.footerLink,
    });
    const write = section.getByRole('link', { name: new RegExp(copy.writeLink) });
    await expect(section.getByRole('link')).toHaveCount(2);
    await expect(write).toHaveAttribute(
      'href',
      `https://${host}.trustpilot.com/evaluate/mythoria.pt`,
    );
    await expect(section.getByRole('link', { name: new RegExp(copy.readLink) })).toHaveAttribute(
      'href',
      `https://${host}.trustpilot.com/review/mythoria.pt`,
    );
    await expect(page.getByRole('link', { name: new RegExp(copy.heroLink) })).toHaveCount(
      established ? 1 : 0,
    );
    await section.scrollIntoViewIfNeeded();
    await expect(section).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(section).toHaveCSS('border-radius', '16px');
    if (locale === 'en-US') {
      const score = TRUSTPILOT_SCORE.toLocaleString('en-US', {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      });
      const reviews =
        TRUSTPILOT_REVIEW_COUNT === 1 ? '1 review' : `${TRUSTPILOT_REVIEW_COUNT} reviews`;
      await expect(page.getByText('stories written', { exact: true })).toBeVisible();
      await expect(page.getByText('56', { exact: true })).toBeVisible();
      await expect(page.getByText(en[trustpilotRatingLabelKey(TRUSTPILOT_SCORE)])).toBeVisible();
      await expect(page.getByText(`${score} out of 5 • ${reviews}`)).toBeVisible();
      await expect(page.getByText(en.reviewPrompt)).toBeVisible();
    }
    if (locale === 'de-DE') {
      const heading = page.getByRole('heading', { name: deHome.HomePage.community.title });
      await expect(heading).toBeVisible();
      expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    const panel = await section.evaluate((el) => {
      const bounds = el.getBoundingClientRect();
      return {
        leftGutter: bounds.left,
        rightGutter: window.innerWidth - bounds.right,
        width: bounds.width,
        height: bounds.height,
        horizontalOverflow: el.scrollWidth - el.clientWidth,
      };
    });
    expect(panel.leftGutter).toBeGreaterThan(0);
    expect(panel.rightGutter).toBeGreaterThan(0);
    expect(panel.width).toBeLessThanOrEqual(352);
    expect(panel.horizontalOverflow).toBeLessThanOrEqual(1);
    expect(panel.height).toBeLessThan(360);
    expect(requests).toEqual([]);
    const path = testInfo.outputPath(`review-${locale}.png`);
    await section.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await section.screenshot({ path, animations: 'disabled' });
    await testInfo.attach('review-section', { path, contentType: 'image/png' });
  });
}
test.describe('independent HTML', () => {
  test.use({ javaScriptEnabled: false });
  test('readers without JavaScript can follow both profile links', async ({ page }) => {
    await page.goto('/pt-PT', { waitUntil: 'domcontentloaded' });
    const schema = JSON.parse((await page.locator('#structured-data').textContent()) ?? '{}');
    expect(schema.sameAs).toContain('https://www.trustpilot.com/review/mythoria.pt');
    expect(schema).not.toHaveProperty('aggregateRating');
    const profile = 'a[href="https://pt.trustpilot.com/review/mythoria.pt"]';
    await expect(
      page.locator('section[aria-labelledby="trustpilot-community-title"]').locator(profile),
    ).toBeVisible();
    await expect(
      page.locator('footer').getByRole('link', { name: new RegExp(pt.footerLink) }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: new RegExp(pt.writeLink) })).toHaveAttribute(
      'href',
      'https://pt.trustpilot.com/evaluate/mythoria.pt',
    );
    await expect(page.locator('script[src*="trustpilot.com"]')).toHaveCount(0);
  });
});
