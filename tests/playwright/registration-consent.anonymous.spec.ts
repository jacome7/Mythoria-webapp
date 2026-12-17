import { expect, test } from './support/fixtures';

test.skip(process.env.PLAYWRIGHT_CLERK_FIXTURE !== '1', 'Requires isolated Clerk controls');

for (const [locale, message] of [
  ['pt-PT', 'Selecione esta opção para continuar.'],
  ['en-US', 'Please check this box to continue.'],
]) {
  test('email registration recovers from missing consent in ' + locale, async ({ page }) => {
    await page.setViewportSize({ width: 430, height: 932 });
    await page.goto('/' + locale + '/sign-up');
    const cookies = page.getByRole('button', { name: /Recusar opcionais|Reject optional/i });
    if (await cookies.isVisible()) await cookies.click();
    const consent = page.getByRole('checkbox', { name: 'Test consent' });
    const form = page.locator('form').filter({ has: consent });
    const submit = page.getByRole('button', { name: 'Test registration' });
    await page.getByLabel('Test email').fill('reader@example.invalid');
    await submit.click();
    await expect(consent).toHaveJSProperty('validationMessage', message);
    await expect(form).not.toHaveAttribute('data-submitted', 'true');
    await consent.check();
    await expect(consent).toHaveJSProperty('validationMessage', '');
    await submit.click();
    await expect(form).toHaveAttribute('data-submitted', 'true');
  });
}
