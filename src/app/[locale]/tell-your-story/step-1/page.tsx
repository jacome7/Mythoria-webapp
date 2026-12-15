'use client';

import RegistrationLink, { SignInLink } from '@/components/RegistrationLink';
import { useAuth } from '@clerk/nextjs';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import StepNavigation from '@/components/StepNavigation';
import ClientAuthWrapper from '@/components/ClientAuthWrapper';
import ProgressIndicator from '@/components/ProgressIndicator';
import { trackStoryCreation } from '@/lib/analytics';
import { setStep1Data, getStep1Data, hasValidStorySession } from '@/lib/story-session';
import { buildStoryAuthReturnSearch } from '@/lib/campaign-context';
import { buildAuthEntryPath } from '@/lib/auth-return';

export default function Step1Page() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const locale = useLocale();
  const tStoryStepsStep1 = useTranslations('StorySteps.step1');
  const searchParams = useSearchParams();
  const returnToReview = searchParams?.get('returnTo') === 'review';
  const hasTrackedStart = useRef(false);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const loading = loadingProfile || userId !== loadedFor;
  const [error, setError] = useState<string | null>(null);
  // Form data
  const [customAuthor, setCustomAuthor] = useState('');
  const [dedicationMessage, setDedicationMessage] = useState('');
  // Original values to track changes
  const [originalValues, setOriginalValues] = useState<{
    customAuthor: string;
    dedicationMessage: string;
  }>({
    customAuthor: '',
    dedicationMessage: '',
  });
  const hasChanges =
    customAuthor !== originalValues.customAuthor ||
    dedicationMessage !== originalValues.dedicationMessage;

  const fetchAuthorData = useCallback(
    async (accountId: string, signal: AbortSignal) => {
      const step1Data = getStep1Data(accountId);
      const savedAuthor = step1Data?.customAuthor ?? '';
      const savedDedication = step1Data?.dedicationMessage ?? '';
      try {
        setLoadingProfile(true);
        setError(null);
        setCustomAuthor(savedAuthor);
        setDedicationMessage(savedDedication);
        setOriginalValues({ customAuthor: savedAuthor, dedicationMessage: savedDedication });

        const response = await fetch('/api/auth/me', { signal });

        if (!response.ok) {
          throw new Error(tStoryStepsStep1('messages.fetchFailed'));
        }

        const data: { displayName: string } = await response.json();
        if (signal.aborted) return;
        if (!hasTrackedStart.current) {
          hasTrackedStart.current = true;
          trackStoryCreation.started({ step_number: 1, user_profile_exists: true });
          trackStoryCreation.stepViewed({ step: 1 });
        }

        if (!step1Data) {
          const defaultAuthor = data.displayName ?? '';
          setCustomAuthor(defaultAuthor);
          setOriginalValues({ customAuthor: defaultAuthor, dedicationMessage: '' });
        }
      } catch (error) {
        if (signal.aborted) return;
        console.error('Error fetching author data:', error);
        setError(tStoryStepsStep1('messages.loadFailed'));
      } finally {
        if (!signal.aborted) {
          setLoadedFor(accountId);
          setLoadingProfile(false);
        }
      }
    },
    [tStoryStepsStep1],
  );
  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;
    const controller = new AbortController();
    void fetchAuthorData(userId, controller.signal);
    return () => controller.abort();
  }, [isLoaded, isSignedIn, userId, fetchAuthorData]);

  const safeQuery = buildStoryAuthReturnSearch(searchParams);
  const redirectPath = `/${locale}/tell-your-story/step-1${safeQuery.size ? `?${safeQuery}` : ''}`;
  const saveDraft = (currentCustomAuthor: string, currentDedicationMessage: string) => {
    if (!userId || userId !== loadedFor) return false;

    const saved = setStep1Data(
      { customAuthor: currentCustomAuthor, dedicationMessage: currentDedicationMessage },
      userId,
    );
    setError(saved ? null : tStoryStepsStep1('messages.saveFailed'));
    return saved;
  };
  const handleNext = async (): Promise<boolean> => {
    if (!customAuthor) {
      setError(tStoryStepsStep1('messages.required'));
      return false; // Prevent navigation
    }

    if (hasChanges && !saveDraft(customAuthor, dedicationMessage)) return false;

    trackStoryCreation.stepCompleted({
      step: 1,
      profile_updated: hasChanges,
      custom_author_provided: !!customAuthor,
      dedication_provided: !!dedicationMessage,
    });
    setOriginalValues({ customAuthor, dedicationMessage });

    return true;
  };
  return (
    <div className="container mx-auto px-2 sm:px-4 py-8">
      <ClientAuthWrapper
        signedOutFallback={
          <div className="text-center space-y-6 max-w-2xl mx-auto">
            <h1 className="text-4xl font-bold">{tStoryStepsStep1('unauthenticated.title')}</h1>
            <p className="text-lg text-gray-600">
              {tStoryStepsStep1('unauthenticated.description')}
            </p>
            <div className="space-y-4 sm:space-y-0 sm:space-x-4">
              <SignInLink
                href={buildAuthEntryPath(locale, 'sign-in', redirectPath)}
                className="btn btn-primary btn-lg"
              >
                {tStoryStepsStep1('unauthenticated.signIn')}
              </SignInLink>
              <RegistrationLink
                href={buildAuthEntryPath(locale, 'sign-up', redirectPath)}
                className="btn btn-outline btn-lg"
              >
                {tStoryStepsStep1('unauthenticated.signUp')}
              </RegistrationLink>
            </div>
          </div>
        }
      >
        <div className="max-w-4xl mx-auto">
          <ProgressIndicator currentStep={1} totalSteps={5} />

          {/* Step content */}
          <div className="card bg-base-100 shadow-xl">
            <div className="card-body">
              <h1 className="card-title text-3xl mb-6">{tStoryStepsStep1('heading')}</h1>

              {loading ? (
                <div className="text-center py-12">
                  <span className="loading loading-spinner loading-lg"></span>
                  <p className="text-lg text-gray-600 mt-4">
                    {tStoryStepsStep1('messages.loadingProfile')}
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  <div className="prose max-w-none mb-6">
                    <p className="text-gray-600">{tStoryStepsStep1('intro')}</p>
                  </div>

                  {error && (
                    <div className="alert alert-error" role="alert">
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        className="stroke-current shrink-0 h-6 w-6"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="2"
                          d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"
                        />
                      </svg>
                      <span>{error}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-6">
                    {/* Author Name Field */}
                    <div className="form-control">
                      <label className="label" htmlFor="book-author-name">
                        <span className="label-text font-semibold">
                          {tStoryStepsStep1('fields.authorName')} <span aria-hidden="true">*</span>
                        </span>
                      </label>
                      <input
                        id="book-author-name"
                        type="text"
                        value={customAuthor}
                        maxLength={255}
                        onChange={(e) => {
                          setCustomAuthor(e.target.value);
                          saveDraft(e.target.value, dedicationMessage);
                        }}
                        placeholder={tStoryStepsStep1('fields.authorNamePlaceholder')}
                        aria-describedby="book-author-help"
                        className="input input-bordered w-full"
                        required
                      />
                      <div className="label">
                        <span
                          className="label-text-alt break-words max-w-full whitespace-normal"
                          id="book-author-help"
                        >
                          {tStoryStepsStep1('fields.authorNameHelp')}
                        </span>
                      </div>
                    </div>

                    {/* Dedication Message Field */}
                    <div className="form-control">
                      <label className="label" htmlFor="book-dedication">
                        <span className="label-text font-semibold">
                          {tStoryStepsStep1('fields.dedication')}
                        </span>
                        <span className="label-text-alt break-words max-w-full whitespace-normal">
                          {tStoryStepsStep1('fields.optional')}
                        </span>
                      </label>
                      <textarea
                        id="book-dedication"
                        value={dedicationMessage}
                        maxLength={2000}
                        onChange={(e) => {
                          setDedicationMessage(e.target.value);
                          saveDraft(customAuthor, e.target.value);
                        }}
                        placeholder={tStoryStepsStep1('fields.dedicationPlaceholder')}
                        className="textarea textarea-bordered h-40 min-[769px]:h-24 w-full"
                        rows={6}
                      />
                    </div>
                  </div>
                </div>
              )}
              <StepNavigation
                currentStep={1}
                totalSteps={5}
                nextHref={
                  returnToReview && !loading && hasValidStorySession()
                    ? '/tell-your-story/step-5'
                    : `/tell-your-story/step-2${safeQuery.size ? `?${safeQuery}` : ''}`
                }
                prevHref={null}
                onNext={handleNext}
                nextDisabled={loading || !customAuthor}
              />
            </div>
          </div>
        </div>
      </ClientAuthWrapper>
    </div>
  );
}
