import { readFileSync } from 'node:fs';
import { expect, test } from './support/fixtures';

const locales = ['en-US', 'pt-PT', 'es-ES', 'fr-FR', 'de-DE'] as const;
type GiftCopy = {
  deliveryTitle: string;
  deliveryBody: string;
  lastMinuteTitle: string;
  lastMinuteBody: string;
  explore: string;
  heading: string;
  close: string;
  printedAfter: string;
} & Record<'printed' | 'local' | 'ebook' | 'audio', { title: string; body: string; cta: string }>;

function copy(locale: string): GiftCopy {
  return JSON.parse(readFileSync(`src/messages/${locale}/HomePage.json`, 'utf8')).HomePage
    .christmasGifts as GiftCopy;
}

for (const locale of locales) {
  for (const width of [390, 1440]) {
    test(`${locale} Christmas gifts at ${width}px`, async ({ page }) => {
      const t = copy(locale);
      await page.setViewportSize({ width, height: 900 });
      await page.clock.install({ time: new Date('2026-12-18T12:00:00Z') });
      await page.goto(`/${locale}`, { waitUntil: 'networkidle' });
      const banner = page.getByTestId('christmas-gift-banner');
      await expect(banner).toHaveAttribute('data-phase', 'delivery');
      await expect(banner).toContainText(t.deliveryTitle);
      await expect(banner).toContainText(t.deliveryBody);
      if (locale === 'pt-PT' || locale === 'es-ES') {
        await expect(banner.getByRole('link')).toHaveAttribute(
          'href',
          locale === 'pt-PT'
            ? '/pt-PT/lp/prendas-de-natal-para-criancas'
            : '/es-ES/lp/regalos-de-navidad-y-reyes-para-ninos',
        );
      }
      const trigger = page.getByRole('button', { name: t.explore });
      await trigger.click();
      const dialog = page.getByRole('dialog', { name: t.heading });
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('footer')).toHaveCount(0);
      for (const kind of ['printed', 'local', 'ebook', 'audio'] as const) {
        const card = dialog.locator(`[data-gift-option="${kind}"]`);
        await expect(card.getByRole('heading', { name: t[kind].title })).toBeVisible();
        await expect(card).toContainText(t[kind].body);
        const link = card.getByRole('link', { name: t[kind].cta });
        const href = await link.getAttribute('href');
        expect(href).toBeTruthy();
        const target = new URL(href!, page.url());
        if (kind === 'local') {
          expect(target.pathname).toBe(`/${locale}/partners`);
          expect(target.hash).toBe('#printers');
        } else {
          expect(target.pathname).toBe(`/${locale}/sign-up`);
          const destination = new URL(target.searchParams.get('redirect')!, page.url());
          expect(destination.pathname).toBe(`/${locale}/tell-your-story/step-1`);
          expect(destination.searchParams.get('primaryIntent')).toBe('christmas');
        }
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1);
    });
  }
}

test('changes and expires at the UTC boundaries without a reload', async ({ page }) => {
  const t = copy('en-US');
  await page.clock.install({ time: new Date('2026-12-19T23:59:00Z') });
  await page.goto('/en-US', { waitUntil: 'networkidle' });
  const banner = page.getByTestId('christmas-gift-banner');
  await expect(banner).toHaveAttribute('data-phase', 'delivery');
  await page.getByRole('button', { name: t.explore }).click();
  await expect(page.getByRole('dialog', { name: t.heading })).toBeVisible();
  await page.clock.fastForward(60_000);
  await expect(banner).toHaveAttribute('data-phase', 'lastMinute');
  await expect(banner).toContainText(t.lastMinuteTitle);
  await expect(banner).toContainText(t.lastMinuteBody);
  await expect(page.getByRole('dialog', { name: t.heading })).toContainText(t.printedAfter);
  await expect(page.locator('[data-gift-option]').last()).toHaveAttribute(
    'data-gift-option',
    'printed',
  );
  await page.clock.fastForward(6 * 24 * 60 * 60 * 1000);
  await expect(banner).toBeHidden();
  await expect(page.getByRole('dialog', { name: t.heading })).toBeHidden();
});
