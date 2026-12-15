/** @jest-environment node */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { euroCopy } from './direct-content';

describe.each(['en-US', 'pt-PT', 'es-ES', 'fr-FR', 'de-DE'])('%s payment copy', (locale) => {
  const path = join(process.cwd(), 'src', 'messages', locale);
  const readText = (file: string) => readFileSync(join(path, file), 'utf8');

  it('keeps the previous terms in the archive and versions the proposed direct terms', () => {
    const current = readText('termsAndConditions.html');
    const archived = readText('terms-archive/euro-cutover-2026-12-15.html');
    const historic = readText('terms-archive/pre-euro-payments.html');
    expect(current).toContain('data-terms-version="euro-2026-12-15-v2"');
    expect(current.match(/<section id="[^"]+"/g)).toEqual(historic.match(/<section id="[^"]+"/g));
    expect(current).toContain('/' + locale + '/pricing');
    expect(current).toContain('support@mythoria.pt');
    expect(current).toMatch(/<section id="changes">[\s\S]*?30/);
    expect(current).not.toMatch(/\b(?:cr[eé]dit(?:o?s?)?|kredite?)\b/i);
    expect(archived.replace(/\s+/g, ' ')).toContain(euroCopy(locale).migration);
    expect(historic).not.toContain(euroCopy(locale).migration);
  });

  it('uses the localized direct welcome and checkout guidance from source bundles', () => {
    const home = JSON.parse(readText('HomePage.json')).HomePage;
    const story = JSON.parse(readText('StorySteps.json')).StorySteps;
    expect(home.cta.subtitle).toBe(euroCopy(locale).welcome);
    expect(story.step4.generationReviewHint).toBe(euroCopy(locale).review);
  });
});
