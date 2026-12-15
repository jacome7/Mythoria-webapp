import { test, expect, type Page } from './support/fixtures';

/**
 * Homepage hero composition tests.
 * Verifies that the paper-cut hero switches composition based on intent
 * (query param and cookie flows) and that all /homepage/ assets load without 404s.
 */

function collectHydrationErrors(page: Page): string[] {
  const hydrationErrors: string[] = [];

  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' && /hydrat/i.test(text)) {
      hydrationErrors.push(text);
    }
  });
  page.on('pageerror', (error) => {
    if (/hydrat/i.test(error.message)) {
      hydrationErrors.push(error.message);
    }
  });

  return hydrationErrors;
}

async function openHomepageWithLegacyIntent(page: Page, intent: 'sports_teams' | 'grandparents') {
  const response = await page.request.get(`/i/${intent}`, {
    headers: { 'accept-language': 'en-US' },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(308);
  expect(response.headers()['location']).toBe(`https://mythoria.pt/en-US?intent=${intent}`);
  const cookies = await page.context().cookies();
  expect(cookies.find((cookie) => cookie.name === 'mythoria_intent_context')?.value).toContain(
    intent,
  );

  // Visit the homepage on the test origin using only the cookie issued by the redirect.
  await page.goto('/en-US', { waitUntil: 'domcontentloaded' });
}

test.describe('Homepage hero — default composition', () => {
  test('renders the generic headline with Christmas art and a Christmas story CTA without setting a campaign cookie', async ({
    page,
  }) => {
    await page.goto('/en-US', { waitUntil: 'domcontentloaded' });

    const hero = page.locator('section.papercut-hero');
    await expect(hero).toBeVisible();
    await expect(hero.locator('h1')).toHaveText('Every story starts with you');
    await expect(page.locator('html')).toHaveAttribute('data-website-theme', 'christmas');
    await expect(hero.locator('.pc-person-slide img').first()).toHaveAttribute('src', /christmas/);
    await expect(hero.getByRole('link', { name: 'Write your own story' })).toHaveAttribute(
      'href',
      /primaryIntent(?:%3D|=)christmas/,
    );
    await expect(hero.locator('.pc-cta + p')).toHaveText(
      'Your first standard eBook is completely free. No credit card required.',
    );
    expect((await page.context().cookies()).some((c) => c.name === 'mythoria_intent_context')).toBe(
      false,
    );
  });

  test('shows optional formats after the creation steps', async ({ page }) => {
    await page.goto('/en-US');
    const prices = page.getByRole('region', {
      name: 'How much does it cost?',
    });
    await expect(prices.getByRole('listitem')).toHaveText([
      /Printed book.*From €27/,
      /Print-ready PDFs.*€4/,
      /Audiobook.*€3/,
    ]);
    await expect(prices).toContainText('Your first standard eBook is completely free.');
    await expect(prices.getByRole('link', { name: 'See all prices' })).toHaveAttribute(
      'href',
      '/en-US/pricing',
    );
  });

  test('no /homepage/ asset returns 404 on default homepage', async ({ page }) => {
    const failed: string[] = [];
    page.on('response', (resp) => {
      if (resp.url().includes('/homepage/') && resp.status() === 404) {
        failed.push(`${resp.status()} ${resp.url()}`);
      }
    });
    await page.goto('/en-US', { waitUntil: 'networkidle' });
    expect(failed, `404s on homepage assets:\n${failed.join('\n')}`).toHaveLength(0);
  });
});

test('Christmas campaign persists on Get Inspired without exposing the public story archive', async ({
  page,
}) => {
  await page.goto('/pt-PT?intent=christmas', { waitUntil: 'networkidle' });
  const cookies = await page.context().cookies();
  expect(cookies.find((cookie) => cookie.name === 'mythoria_intent_context')?.value).toContain(
    'christmas',
  );
  await expect(page.locator('html')).toHaveAttribute('data-website-theme', 'christmas');
  await expect(page.locator('.pc-person-slide img').first()).toHaveAttribute('src', /christmas/);

  await page.locator('header a[href="/pt-PT/get-inspired"]:visible').first().click();
  await expect(page).toHaveURL(/\/pt-PT\/get-inspired$/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('data-website-theme', 'christmas');
  await expect(page.getByRole('heading', { name: 'Histórias em Destaque' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mais histórias públicas' })).toHaveCount(0);
});

test.describe('Homepage hero — mobile motion preferences', () => {
  test.use({ viewport: { width: 360, height: 800 } });

  for (const reducedMotion of ['reduce', 'no-preference'] as const) {
    test(`hydrates at 360px with reduced motion set to ${reducedMotion}`, async ({ page }) => {
      const hydrationErrors = collectHydrationErrors(page);
      await page.emulateMedia({ reducedMotion });
      await page.goto('/en-US', { waitUntil: 'networkidle' });

      const hero = page.locator('.papercut-hero');
      const carousel = hero.locator('.pc-person-viewport');
      await carousel.scrollIntoViewIfNeeded();
      const currentSlide = carousel.locator('.pc-person-slide img').first();
      await expect(currentSlide).toBeVisible();
      const firstSlide = await currentSlide.getAttribute('src');
      expect(firstSlide).toBeTruthy();

      if (reducedMotion === 'reduce') {
        await expect(hero.locator('.pc-motion-layer')).toHaveCount(0);
        await expect(carousel.locator('.pc-person-preload')).toHaveCount(0);
        await expect(currentSlide).toHaveAttribute('src', firstSlide!);
      } else {
        await expect(hero.locator('.pc-motion-layer').first()).toBeAttached();
        await expect(carousel.locator('.pc-person-preload')).toBeAttached();
        await expect(currentSlide).not.toHaveAttribute('src', firstSlide!, { timeout: 10_000 });
      }

      expect(hydrationErrors).toEqual([]);
    });
  }
});

test.describe('Homepage hero — sports_teams via ?intent= query param', () => {
  test('renders sports_teams headline from query intent', async ({ page }) => {
    await page.goto('/en-US?intent=sports_teams', { waitUntil: 'domcontentloaded' });

    const h1 = page.locator('section.papercut-hero h1');
    await expect(h1).toBeVisible();

    // Query intent has precedence over the default composition.
    await expect(h1).toContainText('team', { ignoreCase: true });
  });

  test('no /homepage/ asset returns 404 with ?intent=sports_teams', async ({ page }) => {
    const failed: string[] = [];
    page.on('response', (resp) => {
      if (resp.url().includes('/homepage/') && resp.status() === 404) {
        failed.push(`${resp.status()} ${resp.url()}`);
      }
    });
    await page.goto('/en-US?intent=sports_teams', { waitUntil: 'networkidle' });
    expect(failed, `404s on homepage assets:\n${failed.join('\n')}`).toHaveLength(0);
  });

  test('unknown intent falls back to default composition', async ({ page }) => {
    await page.goto('/en-US?intent=bogus_unknown_intent', { waitUntil: 'domcontentloaded' });
    const hero = page.locator('section.papercut-hero');
    await expect(hero).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-website-theme', 'christmas');
  });
});

test.describe('Homepage hero — sports_teams via /i/ cookie flow', () => {
  test('sets intent cookie and shows sports hero on redirect', async ({ page }) => {
    await openHomepageWithLegacyIntent(page, 'sports_teams');

    const h1 = page.locator('section.papercut-hero h1');
    await expect(h1).toBeVisible();
    await expect(h1).toContainText('team', { ignoreCase: true });
  });

  test('clearing intent cookie reverts to default composition', async ({ page }) => {
    await openHomepageWithLegacyIntent(page, 'sports_teams');

    // Clear the cookie
    await page.context().clearCookies();

    // Navigate fresh
    await page.goto('/en-US', { waitUntil: 'domcontentloaded' });
    const h1 = page.locator('section.papercut-hero h1');
    await expect(h1).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-website-theme', 'christmas');
  });
});

test.describe('Homepage hero — grandparents intent', () => {
  test('switches to grandparents headline with ?intent=grandparents', async ({ page }) => {
    const hydrationErrors = collectHydrationErrors(page);
    await page.goto('/en-US?intent=grandparents', { waitUntil: 'domcontentloaded' });

    const h1 = page.locator('section.papercut-hero h1');
    await expect(h1).toBeVisible();
    await expect(h1).toContainText('Grandparents', { ignoreCase: true });
    expect(hydrationErrors).toEqual([]);
  });

  test('no /homepage/ asset returns 404 with ?intent=grandparents', async ({ page }) => {
    const failed: string[] = [];
    page.on('response', (resp) => {
      if (resp.url().includes('/homepage/') && resp.status() === 404) {
        failed.push(`${resp.status()} ${resp.url()}`);
      }
    });
    await page.goto('/en-US?intent=grandparents', { waitUntil: 'networkidle' });
    expect(failed, `404s on homepage assets:\n${failed.join('\n')}`).toHaveLength(0);
  });

  test('sets intent cookie and shows grandparents hero on redirect', async ({ page }) => {
    const hydrationErrors = collectHydrationErrors(page);
    await openHomepageWithLegacyIntent(page, 'grandparents');

    const h1 = page.locator('section.papercut-hero h1');
    await expect(h1).toBeVisible();
    await expect(h1).toContainText('Grandparents', { ignoreCase: true });

    expect(hydrationErrors).toEqual([]);
  });
});

test.describe('Homepage hero — landing page intent handoff', () => {
  test('updates theme and hero across client navigations within the localized root', async ({
    page,
  }) => {
    const hydrationErrors = collectHydrationErrors(page);
    await page.goto('/pt-PT?intent=christmas', { waitUntil: 'networkidle' });
    await expect(page.locator('html')).toHaveAttribute('data-website-theme', 'christmas');

    const documentRequests: string[] = [];
    page.on('request', (request) => {
      if (request.resourceType() === 'document')
        documentRequests.push(new URL(request.url()).pathname);
    });

    const landingPage = '/pt-PT/lp/livro-personalizado-para-casais';
    await page.locator(`a[href="${landingPage}"]:visible`).first().click();
    await expect(page).toHaveURL(new RegExp(`${landingPage}$`));
    await expect(page.locator('html')).toHaveAttribute('data-website-theme', 'kids');

    await page.locator('header a[href="/pt-PT"]:visible').last().click();
    await expect(page).toHaveURL(/\/pt-PT$/);
    await expect(page.locator('html')).toHaveAttribute('data-website-theme', 'kids');
    await expect(page.locator('section.papercut-hero h1')).toHaveText(
      'A vossa história, eternizada.',
    );
    expect(documentRequests).toEqual([]);
    expect(hydrationErrors).toEqual([]);
  });

  test('grandparents landing page sets homepage intent cookie', async ({ page }) => {
    const hydrationErrors = collectHydrationErrors(page);

    await page.goto('/pt-PT/lp/livro-personalizado-avos-netos', {
      waitUntil: 'domcontentloaded',
    });

    const cookies = await page.context().cookies();
    const intentCookie = cookies.find((c) => c.name === 'mythoria_intent_context');
    expect(intentCookie).toBeDefined();
    expect(decodeURIComponent(intentCookie?.value ?? '')).toContain('grandparents');

    await page.goto('/pt-PT', { waitUntil: 'domcontentloaded' });

    const h1 = page.locator('section.papercut-hero h1');
    await expect(h1).toBeVisible();
    await expect(h1).toContainText('avós', { ignoreCase: true });
    expect(hydrationErrors).toEqual([]);
  });
});

test.describe('Homepage hero — PT-PT campaign URLs', () => {
  for (const campaign of [
    {
      intent: 'romance',
      headline: 'A vossa história, eternizada.',
      clickKey: 'gclid',
      clickValue: 'google-click-1',
      label: 'SEA_PT_Romance_Search_AlwaysOn_202607',
    },
    {
      intent: 'grandparents',
      headline: 'As histórias dos avós, eternizadas.',
      clickKey: 'wbraid',
      clickValue: 'google-click-2',
      label: 'SEA_PT_AvosNetos_Search_Diaspora_202607',
    },
  ]) {
    test(`${campaign.intent} is a direct 200 with persistent context and attribution`, async ({
      page,
      context,
      baseURL,
    }) => {
      const attributionPayloads: Array<Record<string, unknown>> = [];
      await context.addCookies([
        {
          name: 'mythoria_consent',
          value: encodeURIComponent(
            JSON.stringify({
              state: {
                analytics_storage: 'granted',
                ad_storage: 'granted',
                ad_user_data: 'granted',
                ad_personalization: 'granted',
              },
              timestamp: Date.now(),
            }),
          ),
          url: new URL('/pt-PT', baseURL).origin,
          sameSite: 'Lax',
        },
      ]);
      await page.addInitScript(() => {
        window.gtag = (...args: unknown[]) => {
          if (args[0] !== 'get') return;
          const callback = args[3] as (value: unknown) => void;
          callback(args[2] === 'client_id' ? '123.456' : '1712345678');
        };
      });
      await page.route('**/api/analytics/attribution', async (route) => {
        attributionPayloads.push(route.request().postDataJSON() as Record<string, unknown>);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ captured: true }),
        });
      });
      await page.route('**/api/analytics/attribution/link', async (route) => {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Unauthorized' }),
        });
      });

      const campaignUrl = `/pt-PT?intent=${campaign.intent}&utm_source=google&utm_medium=cpc&utm_campaign=${campaign.label}&${campaign.clickKey}=${campaign.clickValue}`;
      const directResponse = await page.request.get(campaignUrl, { maxRedirects: 0 });
      expect(directResponse.status()).toBe(200);
      expect(directResponse.headers().location).toBeUndefined();
      const response = await page.goto(campaignUrl, { waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBe(200);
      const requestUrl = new URL(directResponse.url());
      expect(requestUrl.pathname).toBe('/pt-PT');
      expect(Object.fromEntries(requestUrl.searchParams)).toMatchObject({
        intent: campaign.intent,
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: campaign.label,
        [campaign.clickKey]: campaign.clickValue,
      });
      await expect(page.locator('section.papercut-hero h1')).toContainText(campaign.headline);

      const intentCookie = (await context.cookies()).find(
        (cookie) => cookie.name === 'mythoria_intent_context',
      );
      expect(decodeURIComponent(intentCookie?.value ?? '')).toContain(campaign.intent);

      const campaignPayloads = () => attributionPayloads.filter((payload) => payload.campaign);
      await expect.poll(() => campaignPayloads().length).toBe(1);
      await expect(page).toHaveURL(new URL(`/pt-PT?intent=${campaign.intent}`, baseURL).href);
      expect(campaignPayloads()).toHaveLength(1);
      expect(campaignPayloads()[0]).toMatchObject({
        landingPath: '/pt-PT',
        campaign: {
          utm_source: 'google',
          utm_medium: 'cpc',
          utm_campaign: campaign.label,
          [campaign.clickKey]: campaign.clickValue,
        },
      });
      await page.goto('/pt-PT', { waitUntil: 'domcontentloaded' });
      await expect(page.locator('section.papercut-hero h1')).toContainText(campaign.headline);
    });
  }
});
