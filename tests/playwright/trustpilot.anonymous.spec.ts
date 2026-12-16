import { expect, test, type Page } from './support/fixtures';
import english from '../../src/messages/en-US/Trustpilot.json';
import portuguese from '../../src/messages/pt-PT/Trustpilot.json';
import choices from '../../src/messages/pt-PT/CookieConsent.json';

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
    name: english.footerLink,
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
    await expect(
      section.getByRole('link', { name: new RegExp(english.writeLink) }),
    ).toHaveAttribute('href', 'https://www.trustpilot.com/evaluate/mythoria.pt');
    await expect(section.getByRole('link', { name: new RegExp(english.readLink) })).toHaveAttribute(
      'href',
      `https://www.trustpilot.com${profilePath}`,
    );
    expect(source).toContain('https://www.trustpilot.com/evaluate/mythoria.pt');
    await section.scrollIntoViewIfNeeded();
  } else {
    await expect(section).toHaveCount(0);
  }

  await expect(page.getByRole('link', { name: new RegExp(english.heroLink) })).toHaveCount(
    homepage && established ? 1 : 0,
  );
  await expect(page.getByText(english.pricingIntro)).toHaveCount(homepage && established ? 1 : 0);
  await expect(page.locator('.trustpilot-widget')).toHaveCount(0);
  expect(requests).toEqual([]);
});

test.describe('mocked Trustpilot review collector', () => {
  test.skip(!homepage || !collector, 'Requires the homepage and collector flags');

  test('shows the official collector after consent and restores direct links on withdrawal', async ({
    page,
  }) => {
    const requests = await mockTrustpilot(page);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/pt-PT', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: choices.rejectAll }).click();
    const write = page.getByRole('link', { name: new RegExp(portuguese.writeLink) });
    const read = page
      .getByRole('region', { name: portuguese.footerLink })
      .getByRole('link', { name: new RegExp(portuguese.readLink) });
    const iframe = page.locator('iframe[title="Mock Trustpilot collector"]');
    const toggle = async (enable: boolean) => {
      await page.locator('footer').getByRole('button', { name: choices.manageCookies }).click();
      const dialog = page.getByRole('dialog', { name: choices.title });
      await dialog
        .getByRole('checkbox', { name: new RegExp(choices.trustpilotTitle) })
        .setChecked(enable);
      await dialog.getByRole('button', { name: choices.savePreferences }).click();
      await read.scrollIntoViewIfNeeded();
    };
    await write.scrollIntoViewIfNeeded();
    await expect(iframe).toHaveCount(0);
    expect(requests).toEqual([]);
    await toggle(true);
    await expect(iframe).toBeVisible();
    await expect(write).toHaveCount(0);
    await expect(read).toBeVisible();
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
    await toggle(false);
    await expect(iframe).toHaveCount(0);
    await expect(write).toBeVisible();
    await toggle(true);
    await expect(iframe).toBeVisible();
    expect(requests).toEqual([
      '/bootstrap/v5/tp.widget.bootstrap.min.js',
      '/mock-collector',
      '/mock-collector',
    ]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await read.scrollIntoViewIfNeeded();
    await expect(iframe).toBeVisible();
    await page.goto('/pt-PT/privacy-policy', { waitUntil: 'domcontentloaded' });
    await expect(iframe).toHaveCount(0);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await read.scrollIntoViewIfNeeded();
    await expect(iframe).toBeVisible();
  });

  for (const outcome of ['load', 'blocked', 'timeout'] as const) {
    test(`accept all automatically attempts the widget, with working fallback: ${outcome}`, async ({
      page,
    }) => {
      if (outcome === 'timeout') await page.clock.install();
      const requests = await mockTrustpilot(page, outcome);
      await page.goto('/en-US', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Accept all', exact: true }).click();
      const section = page.getByRole('region', { name: english.footerLink });
      await section.scrollIntoViewIfNeeded();
      await expect.poll(() => requests[0]).toBe('/bootstrap/v5/tp.widget.bootstrap.min.js');
      await expect(section.getByRole('link', { name: new RegExp(english.readLink) })).toBeVisible();
      if (outcome === 'load') {
        await expect(section.locator('iframe')).toBeVisible();
        await expect(section.getByRole('link')).toHaveCount(1);
        return;
      }
      if (outcome === 'timeout') {
        await page.locator('.trustpilot-widget').waitFor({ state: 'attached' });
        await page.clock.fastForward(8_001);
      }
      await expect(page.locator('.trustpilot-widget')).toHaveCount(0);
      const direct = section.getByRole('link', { name: new RegExp(english.writeLink) });
      await expect(direct).toBeVisible();
      await expect(direct).toHaveAttribute(
        'href',
        'https://www.trustpilot.com/evaluate/mythoria.pt',
      );
      await direct.click({ trial: true });
    });
  }
});
