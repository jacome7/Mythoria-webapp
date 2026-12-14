/** @jest-environment node */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { directMessages } from '@/i18n/direct-messages';
import { directFaqEntries, directTerms, euroCopy } from './direct-content';

describe.each(['en-US', 'pt-PT', 'es-ES', 'fr-FR', 'de-DE'])(
  '%s direct payment information',
  (locale) => {
    const path = join(process.cwd(), 'src', 'messages', locale);
    const c = euroCopy(locale);
    it('preserves legal sections and the old terms, replacing legacy payment clauses only in direct mode', () => {
      const html = readFileSync(join(path, 'termsAndConditions.html'), 'utf8');
      const current = directTerms(html, locale);
      expect(current).toContain(c.shipping);
      expect(current).toContain(c.migration);
      expect(current).toContain(c.refunds);
      expect(current).toContain('30');
      expect(current.match(/<section /g)?.length).toBe(html.match(/<section /g)?.length);
      expect(current).not.toMatch(/<strong>cr[eé]dit/i);
      expect(html).not.toContain(c.migration);
    });
    it('does not leak the legacy welcome offer from the browser loader', () => {
      const messages: Record<string, any> = {};
      for (const file of readdirSync(path).filter((f) => f.endsWith('.json'))) {
        const name = file.slice(0, -5);
        const raw = JSON.parse(readFileSync(join(path, file), 'utf8'));
        messages[name] = raw[name] ?? raw;
      }
      const current = directMessages(messages, locale);
      expect(current.HomePage.cta.subtitle).toBe(c.welcome);
      expect(current.AIImageEditor.radio.convert).toBe(c.convert);
      expect(current.StorySteps.step4.generationReviewHint).toBe(c.review);
      expect(current.ProfilePage.intro).toBe(c.profile);
      expect(messages.HomePage.cta.subtitle).not.toBe(c.welcome);
    });
    it('covers pricing and support outside the traditional FAQ section', () => {
      const legacy = {
        faqKey: 'need-credit-card-for-free-book',
        title: 'Sign up',
        contentMdx: '5 credits',
      };
      expect(directFaqEntries([legacy], 'getting-started-and-accounts', locale)[0].contentMdx).toBe(
        c.noCard,
      );
      expect(
        directFaqEntries([legacy], 'credits-pricing-and-payments', locale)[0].contentMdx,
      ).toContain(c.wallet);
    });
  },
);
