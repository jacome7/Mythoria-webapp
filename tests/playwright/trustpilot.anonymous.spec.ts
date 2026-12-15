import { expect, test, type Page } from './support/fixtures';
import english from '../../src/messages/en-US/Trustpilot.json';
import portuguese from '../../src/messages/pt-PT/Trustpilot.json';

const homepage = (process.env.TRUSTPILOT_HOMEPAGE_ENABLED ?? 'true') === 'true';
const collector = process.env.TRUSTPILOT_COLLECTOR_ENABLED === 'true';
const established = process.env.TRUSTPILOT_ESTABLISHED_PROFILE === 'true';
const profilePath = '/review/mythoria.pt';
const isTrustpilot = (url: URL) =>
  url.hostname === 'trustpilot.com' || url.hostname.endsWith('.trustpilot.com');

async function mockTrustpilot(page: Page, outcome: 'load' | 'blocked' | 'timeout' = 'load') {
  const requests: string[] = [];

  await page.context().route(isTrustpilot, (route) => {
    const url = new URL(route.request().url());
    requests.push(url.pathname);

    if (url.pathname === '/bootstrap/v5/tp.widget.bootstrap.min.js' && outcome !== 'blocked') {
      return route.fulfill({
        contentType: 'application/javascript',
        body: `window.Trustpilot = {
          loadFromElement(element) {
            if (${outcome === 'timeout'}) return;
            const frame = document.createElement('iframe');
            frame.title = 'Mock Trustpilot collector';
            frame.src = 'https://widget.trustpilot.com/mock-collector';
            element.append(frame);
          }
        };`,
      });
    }

    if (url.pathname === '/mock-collector') {
      return route.fulfill({ contentType: 'text/html', body: 'Mock review collector' });
    }

    return route.abort();
  });

  return requests;
}

test('homepage review copy respects its flags and footer profile stays available', async ({
  page,
}) => {
  const requests = await mockTrustpilot(page);
  const response = await page.goto('/en-US', { waitUntil: 'domcontentloaded' });
  const source = await response?.text();
  await page.getByRole('button', { name: 'Reject optional' }).click();
  const section = page.getByRole('region', {
    name: established ? english.establishedTitle : english.earlyTitle,
  });
  const footer = page.getByRole('navigation', { name: 'Footer' }).getByRole('link', {
    name: new RegExp(english.footerLink),
  });

  await expect(footer).toHaveAttribute('href', `https://www.trustpilot.com${profilePath}`);
  await expect(footer).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(footer).toHaveAttribute('target', '_blank');
  const organizationSchema = page.locator('#structured-data');
  await organizationSchema.waitFor({ state: 'attached' });
  const schema = JSON.parse((await organizationSchema.textContent()) ?? '{}');
  expect(schema.sameAs).toContain(`https://www.trustpilot.com${profilePath}`);
  expect(schema).not.toHaveProperty('aggregateRating');

  if (homepage) {
    await expect(section.getByRole('heading', { name: english.faqTitle })).toBeVisible();
    await expect(section.getByText(english.faqBody)).toBeVisible();
    expect(source).toContain(english.faqBody);
    await section.scrollIntoViewIfNeeded();
  } else {
    await expect(section).toHaveCount(0);
    expect(source).not.toContain(english.faqBody);
  }

  await expect(page.getByRole('link', { name: new RegExp(english.heroLink) })).toHaveCount(
    homepage && established ? 1 : 0,
  );
  await expect(page.getByText(english.pricingIntro)).toHaveCount(homepage && established ? 1 : 0);
  await expect(page.getByRole('button', { name: english.widgetLoad })).toHaveCount(
    homepage && collector ? 1 : 0,
  );
  expect(requests).toEqual([]);
});

test.describe('mocked Trustpilot review collector', () => {
  test.skip(!homepage || !collector, 'Requires the homepage and collector flags');

  test('loads only on permission and removes the iframe when permission is withdrawn', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 402, height: 874 });
    const requests = await mockTrustpilot(page);
    await page.goto('/pt-PT', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Recusar opcionais' }).click();
    const load = page.getByRole('button', { name: portuguese.widgetLoad });
    const hide = page.getByRole('button', { name: portuguese.widgetHide });
    const iframe = page.locator('iframe[title="Mock Trustpilot collector"]');
    await load.scrollIntoViewIfNeeded();

    await expect(load).toBeVisible();
    await expect(iframe).toHaveCount(0);
    expect(requests).toEqual([]);

    await load.click();
    await expect(iframe).toBeVisible();
    await expect(page.locator('.trustpilot-widget')).toHaveAttribute('data-locale', 'pt-PT');
    await expect(page.locator('.trustpilot-widget')).toHaveAttribute('data-style-height', '52px');
    await expect(page.locator('.trustpilot-widget')).toHaveAttribute('data-style-width', '100%');
    await expect(page.locator('.trustpilot-widget')).toHaveAttribute(
      'data-template-id',
      '56278e9abfbbba0bdcd568bc',
    );
    await expect(page.locator('.trustpilot-widget')).toHaveAttribute(
      'data-businessunit-id',
      '6895c2666fc1584e61ce8d43',
    );
    await hide.click();
    await expect(iframe).toHaveCount(0);
    await load.click();
    await expect(iframe).toBeVisible();
    expect(requests).toEqual([
      '/bootstrap/v5/tp.widget.bootstrap.min.js',
      '/mock-collector',
      '/mock-collector',
    ]);

    await page
      .getByRole('region', {
        name: established ? portuguese.establishedTitle : portuguese.earlyTitle,
      })
      .getByRole('link', { name: portuguese.privacyLink })
      .click();
    await expect(page).toHaveURL(/\/pt-PT\/privacy-policy$/);
    await expect(iframe).toHaveCount(0);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await expect(load).toBeVisible();
    await expect(iframe).toHaveCount(0);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(load).toBeVisible();
    await expect(iframe).toHaveCount(0);
    expect(requests).toHaveLength(3);
  });

  test('provides a direct profile link when the bootstrap is blocked', async ({ page }) => {
    const requests = await mockTrustpilot(page, 'blocked');
    await page.goto('/en-US', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Reject optional' }).click();
    await page.getByRole('button', { name: english.widgetLoad }).click();

    const error = page.getByRole('status').filter({ hasText: english.widgetError });
    await expect(error).toBeVisible();
    await expect(
      error.getByRole('link', { name: new RegExp(english.profileLink) }),
    ).toHaveAttribute('href', `https://www.trustpilot.com${profilePath}`);
    expect(requests).toEqual(['/bootstrap/v5/tp.widget.bootstrap.min.js']);
  });

  test('provides the fallback when the script never creates an iframe', async ({ page }) => {
    await page.clock.install();
    const requests = await mockTrustpilot(page, 'timeout');
    await page.goto('/en-US', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Reject optional' }).click();
    await page.getByRole('button', { name: english.widgetLoad }).click();
    await page.locator('.trustpilot-widget').waitFor({ state: 'attached' });

    await page.clock.fastForward(8_001);

    await expect(page.getByRole('status').filter({ hasText: english.widgetError })).toBeVisible();
    await expect(page.locator('.trustpilot-widget')).toHaveCount(0);
    expect(requests).toEqual(['/bootstrap/v5/tp.widget.bootstrap.min.js']);
  });
});
