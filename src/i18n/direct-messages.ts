import { euroCopy } from '@/lib/direct-content';

export function directMessages<T extends Record<string, unknown>>(messages: T, locale: string): T {
  const copy = euroCopy(locale);
  // Imported translations are cached between requests. Never mutate the originals.
  const direct = structuredClone(messages);
  const overrides: Record<string, string> = {
    'StorySteps.step4.generationReviewHint': copy.review,
    'ProfilePage.intro': copy.profile,
    'AIImageEditor.radio.convert': copy.convert,
    'AIImageEditor.helper.editUsesCredit': copy.image_edits,
    'HomePage.cta.subtitle': copy.welcome,
    'HomePage.whyChooseMythoria.features.gentleCreditSystem.title': copy.prices,
    'HomePage.whyChooseMythoria.features.gentleCreditSystem.description': copy.intro,
    'LandingPages.pricing.body': copy.intro,
    'LandingPages.pricing.cta': copy.prices,
    'Faq.sections.credits-pricing-and-payments': copy.title,
    'ContactUsPage.categories.credits': copy.title,
    'ContactUsPage.categoriesShort.credits': copy.title,
    'ContactUsPage.bonus.content': copy.bonus,
    'ContactUsPage.bonus.disclaimer': copy.title,
    'ContactForm.categoriesShort.credits': copy.title,
    'Referrals.faq.purchases.a': copy.commission,
    'Referrals.faq.discount.a': copy.referral,
    'DeleteAccount.loggedIn.consequences.item3': copy.close,
    'DeleteAccount.warning.description': copy.close,
    'SurveyReward.honesty': copy.survey,
    'OnboardingProfile.gift.copy': copy.welcome,
    'OnboardingProfile.gift.button.claimed': copy.gift,
    'MyStoriesPage.signedOut.needSignIn': copy.signin,
    'Header.navigation.creditsAndPayments': copy.title,
  };
  for (const [path, value] of Object.entries(overrides)) {
    const keys = path.split('.');
    const key = keys.pop()!;
    const container = keys.reduce<Record<string, unknown> | undefined>(
      (obj, k) => obj?.[k] as Record<string, unknown> | undefined,
      direct,
    );
    if (container && key in container) container[key] = value;
  }
  return direct;
}
