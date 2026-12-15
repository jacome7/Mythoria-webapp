'use client';

import { Show, RedirectToSignIn, useAuth } from '@clerk/nextjs';
import { useState, useEffect, Suspense, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  PiArrowRight,
  PiBookOpen,
  PiHeadphones,
  PiPrinter,
  PiShareNetwork,
  PiSparkleFill,
} from 'react-icons/pi';
import ThemedArtwork from '@/components/ThemedArtwork';
import StepNavigation from '@/components/StepNavigation';
import ProgressIndicator from '@/components/ProgressIndicator';
import StoryGenerationProgress from '@/components/StoryGenerationProgress';
import { trackStoryCreation } from '@/lib/analytics';
import { getCurrentStoryId, getStep1Data } from '@/lib/story-session';
import { fetchStoryData } from '@/lib/story';
import { useStorySessionGuard } from '@/hooks/useStorySessionGuard';
import type { StoryData } from '@/types/story';
import { isPremiumBookAudience, premiumBookType } from '@/lib/premium-children-book/contract';
import styles from './Confirmation.module.css';
import { CheckoutPrice } from '@/components/direct-payments/DirectPrice';
import { useDirectCheckout } from '@/components/direct-payments/useDirectCheckout';
import { CheckoutActionLabel } from '@/components/direct-payments/CheckoutActionLabel';
import { bookReviewPath } from '@/components/direct-payments/checkout-client';

const creationStages = [
  {
    label: 'confirmation.writeStory',
    src: '/Papercut_icons/PaperAndPencil.webp',
    width: 256,
    height: 282,
  },
  {
    label: 'confirmation.createArtwork',
    src: '/Papercut_icons/Color_pallete.webp',
    width: 256,
    height: 241,
  },
  {
    label: 'confirmation.bookReady',
    src: '/Papercut_icons/openBook.webp',
    width: 256,
    height: 235,
  },
] as const;

const storyOutcomes = [
  { label: 'confirmation.readOnline', Icon: PiBookOpen },
  { label: 'confirmation.share', Icon: PiShareNetwork },
  { label: 'confirmation.requestPrint', Icon: PiPrinter },
  { label: 'confirmation.listenOnline', Icon: PiHeadphones },
] as const;

export default function Step5PageWrapper() {
  return (
    <Suspense>
      <Step5Route />
    </Suspense>
  );
}

function Step5Route() {
  const searchParams = useSearchParams();
  const editStoryId = searchParams?.get('edit');
  const recoveryOrderId = searchParams?.get('recoverOrder');
  const retryStory = searchParams?.get('retry') === '1';
  return (
    <Step5Page
      key={`${editStoryId}:${recoveryOrderId}:${retryStory}`}
      editStoryId={editStoryId}
      recoveryOrderId={recoveryOrderId}
      retryStory={retryStory}
    />
  );
}

function Step5Page({
  editStoryId,
  recoveryOrderId,
  retryStory,
}: {
  editStoryId?: string | null;
  recoveryOrderId?: string | null;
  retryStory: boolean;
}) {
  const { isSignedIn, userId } = useAuth();
  const locale = useLocale();
  const tStoryStepsStep5 = useTranslations('StorySteps.step5');
  const tBook = useTranslations('PremiumBook');
  const tRecovery = useTranslations('Recovery');
  const tGraphicalStyles = useTranslations('GraphicalStyles');

  const [loading, setLoading] = useState(true);

  const [storyGenerationStarted, setStoryGenerationStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessionStoryId = useStorySessionGuard({ enabled: !editStoryId && !recoveryOrderId });
  const currentStoryId = editStoryId ?? sessionStoryId;
  const [storyData, setStoryData] = useState<StoryData | null>(null);

  const hasTrackedStepView = useRef(false);

  const isPremiumBook = storyData?.bookType === premiumBookType;
  const checkout = useDirectCheckout(
    storyData && currentStoryId && !storyGenerationStarted
      ? {
          product: isPremiumBook ? 'premium_ebook' : 'ebook',
          targetId: currentStoryId,
        }
      : null,
  );
  const needsFormatCorrection =
    isPremiumBook &&
    storyData.bookFormatEditable &&
    (!storyData.premiumBookPilot || !isPremiumBookAudience(storyData.targetAudience));
  const canGenerate = Boolean(
    checkout.quote && !['refunded', 'expired'].includes(checkout.quote.status ?? ''),
  );

  const loadStoryData = async (storyId: string) => {
    try {
      const data = await fetchStoryData(storyId);
      setStoryData(data);
      if (
        !recoveryOrderId &&
        !retryStory &&
        (data.status === 'writing' || data.status === 'published') &&
        !['failed', 'cancelled'].includes(data.storyGenerationStatus ?? '')
      ) {
        setStoryGenerationStarted(true);
      }
    } catch (error) {
      console.error('Error fetching story data:', error);
      setError(tStoryStepsStep5('alerts.failedToFetchStoryData'));
    }
  };

  useEffect(() => {
    if (!currentStoryId) return;

    void loadStoryData(currentStoryId).finally(() => {
      setLoading(false);
    });
  }, [currentStoryId, recoveryOrderId, retryStory]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (
      !isSignedIn ||
      loading ||
      !currentStoryId ||
      !storyData ||
      (!checkout.quote && !checkout.error) ||
      hasTrackedStepView.current
    )
      return;

    hasTrackedStepView.current = true;
    trackStoryCreation.stepViewed({
      step: 5,
      story_id: currentStoryId,
      has_pricing: !!checkout.quote,
      can_generate: canGenerate,
    });
  }, [canGenerate, currentStoryId, checkout.quote, checkout.error, isSignedIn, loading, storyData]);

  const getBookDetails = (story: StoryData) => {
    const step1Data =
      !recoveryOrderId && !retryStory && (!editStoryId || getCurrentStoryId() === currentStoryId)
        ? getStep1Data(userId)
        : null;

    return {
      dedicationMessage: step1Data?.dedicationMessage ?? story.dedicationMessage ?? '',
      customAuthor: step1Data?.customAuthor ?? story.customAuthor ?? '',
    };
  };

  const handleCompleteStory = async () => {
    if (!currentStoryId || !storyData || needsFormatCorrection || !canGenerate) return;
    trackStoryCreation.generateClicked({
      step: 5,
      story_id: currentStoryId,
      has_story_data: true,
      has_pricing: true,
      can_generate: true,
    });
    await checkout.purchase({
      kind: 'ebook',
      storyId: currentStoryId,
      body: {
        features: { ebook: true, printed: false, audiobook: false },
        expectedBookType: storyData.bookType,
        ...getBookDetails(storyData),
      },
    });
  };

  if (loading && (!recoveryOrderId || currentStoryId)) {
    return (
      <div className="container mx-auto px-4 py-8">
        {' '}
        <div className="max-w-4xl mx-auto text-center">
          <div className="loading loading-spinner loading-lg"></div>
          <p className="mt-4">{tStoryStepsStep5('loadingStoryData')}</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <Show when="signed-out">
        <RedirectToSignIn />
      </Show>

      <Show when="signed-in">
        {storyGenerationStarted ? (
          <div data-wizard-step="5" className={styles.generation}>
            <StoryGenerationProgress
              storyId={currentStoryId!}
              storyTitle={storyData?.title}
              premiumBook={isPremiumBook}
              paymentHistoryUrl={'/' + locale + '/credits-and-payments'}
              retryUrl={bookReviewPath(locale, currentStoryId!)}
            />
          </div>
        ) : (
          <div data-wizard-step="5" className={styles.confirmation}>
            <div className={styles.wizardProgress}>
              <ProgressIndicator currentStep={5} totalSteps={5} showStepsOnMobile />
            </div>

            <div className={styles.panel}>
              <p className={styles.finale}>{tStoryStepsStep5('heading')}</p>

              {error && (
                <div className="alert alert-error mb-4" role="alert">
                  <span>{error}</span>
                </div>
              )}

              {storyData ? (
                <>
                  <header className={styles.intro}>
                    <span className={styles.flourish} aria-hidden="true">
                      <PiSparkleFill />
                    </span>
                    <h1 className={styles.title}>
                      {isPremiumBook ? tBook('title') : tStoryStepsStep5('confirmation.title')}
                    </h1>
                    <p className={styles.storyTitle}>{storyData.title}</p>
                  </header>

                  <dl className="mb-5 grid gap-3 rounded-xl bg-base-200 p-4 sm:grid-cols-3">
                    <div>
                      <dt className="font-semibold">{tRecovery('language')}</dt>
                      <dd>{storyLanguageLabel(locale, storyData.storyLanguage)}</dd>
                    </div>
                    <div>
                      <dt className="font-semibold">
                        {isPremiumBook ? tBook('format') : tRecovery('chapters')}
                      </dt>
                      <dd>
                        {isPremiumBook
                          ? tRecovery('illustratedSpreads')
                          : (storyData.chapterCount ?? tRecovery('automatic'))}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-semibold">{tRecovery('illustrationStyle')}</dt>
                      <dd>
                        {storyData.graphicalStyle
                          ? tGraphicalStyles(storyData.graphicalStyle)
                          : tRecovery('automatic')}
                      </dd>
                    </div>
                  </dl>

                  <section className={styles.section} aria-labelledby="confirmation-next-heading">
                    <h2 id="confirmation-next-heading" className={styles.sectionHeading}>
                      {tStoryStepsStep5('confirmation.nextHeading')}
                    </h2>
                    <ol className={styles.stages} role="list">
                      {creationStages.map(({ label, src, width, height }, index) => (
                        <li key={label} className={styles.stage}>
                          <ThemedArtwork
                            src={src}
                            alt=""
                            width={width}
                            height={height}
                            sizes="(max-width: 768px) 72px, 120px"
                            className={styles.stageArtwork}
                          />
                          <span>{tStoryStepsStep5(label)}</span>
                          {index < creationStages.length - 1 && (
                            <PiArrowRight className={styles.stageArrow} aria-hidden="true" />
                          )}
                        </li>
                      ))}
                    </ol>
                  </section>

                  <section
                    className={styles.section}
                    aria-labelledby="confirmation-outcomes-heading"
                  >
                    <span className={styles.flourish} aria-hidden="true">
                      <PiSparkleFill />
                    </span>
                    <h2 id="confirmation-outcomes-heading" className={styles.sectionHeading}>
                      {tStoryStepsStep5('confirmation.outcomesHeading')}
                    </h2>
                    <ul className={styles.outcomes} role="list">
                      {storyOutcomes.map(({ label, Icon }) => (
                        <li key={label}>
                          <Icon aria-hidden="true" />
                          <span>{tStoryStepsStep5(label)}</span>
                        </li>
                      ))}
                    </ul>
                    <p className={styles.optional}>
                      {tStoryStepsStep5('confirmation.optionalAddOns')}
                    </p>
                  </section>

                  <CheckoutPrice {...checkout} />

                  {needsFormatCorrection && (
                    <div role="alert" className="alert alert-warning mt-4">
                      {tBook('correctFormat')}
                    </div>
                  )}
                </>
              ) : (
                <h1 className={`${styles.title} py-8 text-center`}>
                  {tStoryStepsStep5('storyDataNotAvailable')}
                </h1>
              )}

              <div className={styles.actions}>
                <StepNavigation
                  currentStep={5}
                  totalSteps={5}
                  nextHref={null}
                  prevHref={
                    recoveryOrderId
                      ? null
                      : editStoryId
                        ? `/tell-your-story/step-4?edit=${editStoryId}`
                        : '/tell-your-story/step-4'
                  }
                  nextDisabled={
                    !storyData || checkout.busy || !canGenerate || needsFormatCorrection
                  }
                  busy={checkout.busy}
                  onNext={storyData ? handleCompleteStory : undefined}
                  prevLabel={tStoryStepsStep5('confirmation.back')}
                  nextLabel={
                    checkout.busy ? (
                      tStoryStepsStep5('startingGeneration')
                    ) : (
                      <CheckoutActionLabel
                        quote={checkout.quote}
                        fallback={tStoryStepsStep5('generateMyStory')}
                        generate
                      />
                    )
                  }
                  inline
                />
              </div>
            </div>
          </div>
        )}
      </Show>
    </>
  );
}

function storyLanguageLabel(locale: string, storyLanguage?: string | null) {
  try {
    return new Intl.DisplayNames(locale, { type: 'language' }).of(storyLanguage || locale);
  } catch {
    return storyLanguage || locale;
  }
}
