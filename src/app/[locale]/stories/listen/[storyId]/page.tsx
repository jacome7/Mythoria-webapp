'use client';

import RegistrationLink, { SignInLink } from '@/components/RegistrationLink';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, BookOpen, Copy, CreditCard, Edit3, Share2, Volume2 } from 'lucide-react';
import { Show } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import { useParams } from 'next/navigation';
import ToastContainer from '../../../../../components/ToastContainer';
import { useToast } from '@/hooks/useToast';
import ShareModal from '../../../../../components/ShareModal';
import StoryPrintActions from '../../../../../components/StoryPrintActions';
import {
  useCastAudioPlayer,
  AudioChapterList,
  hasAudiobook,
  getAudioChapters,
} from '@/components/AudioPlayer';
import PremiumAudiobookPlayer from '@/components/AudioPlayer/PremiumAudiobookPlayer';
import type { PremiumAudioMetadata } from '@/lib/premium-children-book/audiobook';
import { SelfPrintModal } from '../../../../../components/self-print/SelfPrintModal';
import VoiceSamplePlayer from '@/components/VoiceSamplePlayer';
import { AudiobookProgressPanel } from '@/components/AudiobookGenerationProgress';
import { useAudiobookProgress } from '@/hooks/useAudiobookProgress';
import { getAvailableVoices, getRecommendedVoice, getTTSProvider } from '@/lib/voice-options';
import { TargetAudience } from '@/types/story-enums';
import { getGoogleAnalyticsContext } from '@/lib/analytics';
import { conversions } from '@/lib/openai-ads/events';
import { trackOpenAiAdsEvent } from '@/lib/openai-ads/pixel';
import { useDirectPayments } from '@/components/direct-payments/DirectPaymentsProvider';
import { CheckoutPrice } from '@/components/direct-payments/DirectPrice';
import { useDirectCheckout } from '@/components/direct-payments/useDirectCheckout';
import { CheckoutActionLabel } from '@/components/direct-payments/CheckoutActionLabel';

interface Story {
  storyId: string;
  title: string;
  status: 'draft' | 'writing' | 'published';
  bookType?: 'standard' | 'premium_children';
  premiumRevision?: string;
  premiumAudio?: PremiumAudioMetadata;
  audiobookUri?:
    | Array<{
        chapterTitle: string;
        audioUri: string;
        duration: number;
        imageUri?: string;
      }>
    | Record<string, string>;
  targetAudience?: string;
  graphicalStyle?: string;
  createdAt: string;
  updatedAt: string;
}

interface Chapter {
  id: string;
  chapterNumber: number;
  title: string;
  imageUri: string | null;
  imageThumbnailUri: string | null;
  htmlContent: string;
  audioUri: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

interface UserCredits {
  currentBalance: number;
  creditHistory: Array<{
    id: string;
    amount: number;
    description: string;
    transactionType: string;
    createdAt: string;
    balanceAfter: number;
  }>;
}

interface AudiobookCost {
  credits: number;
  name: string;
  description: string;
}

interface VoiceSelectorProps {
  selectedVoice: string;
  onVoiceChange: (voice: string) => void;
  voiceOptions: Array<{ value: string; label: string }>;
  tVoices: (key: string) => string;
  sampleUrl: string;
}

function VoiceSelector({
  selectedVoice,
  onVoiceChange,
  voiceOptions,
  tVoices,
  sampleUrl,
}: VoiceSelectorProps) {
  return (
    <div className="space-y-4">
      <div className="form-control w-full">
        <label className="label">
          <span className="label-text font-medium">{tVoices('selectVoice')}</span>
        </label>
        <select
          className="select select-bordered w-full"
          value={selectedVoice}
          onChange={(e) => onVoiceChange(e.target.value)}
        >
          {voiceOptions.map((voice) => (
            <option key={voice.value} value={voice.value}>
              {voice.label}
            </option>
          ))}
        </select>
      </div>

      <VoiceSamplePlayer sampleUrl={sampleUrl} />

      {selectedVoice && (
        <p className="text-sm text-base-content/60 text-left">
          {tVoices(`descriptions.${selectedVoice.toLowerCase()}`)}
        </p>
      )}
    </div>
  );
}

export default function ListenStoryPage() {
  const router = useRouter();
  const params = useParams<{ storyId?: string }>();
  const locale = useLocale();
  const tVoices = useTranslations('Voices');
  const tErrors = useTranslations('Errors');
  const tListenStory = useTranslations('ListenStory');
  const tProgress = useTranslations('AudiobookGenerationProgress');
  const tPublicStoryPage = useTranslations('PublicStoryPage');
  const tActions = useTranslations('Actions');
  const tRecovery = useTranslations('Recovery');
  const tCreditsDisplay = useTranslations('CreditsDisplay');

  const directPayments = useDirectPayments();
  const storyId = (params?.storyId as string | undefined) ?? '';
  const [story, setStory] = useState<Story | null>(null);
  const directCheckout = useDirectCheckout(
    directPayments && story ? { product: 'audiobook', targetId: storyId } : null,
  );
  const retryDispatch = directCheckout.quote?.dispatchPending === true;

  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showSelfPrintModal, setShowSelfPrintModal] = useState(false);
  const [userCredits, setUserCredits] = useState<UserCredits | null>(null);
  const [audiobookCost, setAudiobookCost] = useState<AudiobookCost | null>(null);
  const [isGeneratingAudio, setIsGeneratingAudio] = useState(false);
  const {
    progress: audiobookProgress,
    error: progressError,
    refresh: refreshProgress,
  } = useAudiobookProgress(storyId);
  const previousProgress = useRef<string | null>(null);
  const [selectedVoice, setSelectedVoice] = useState<string>(getRecommendedVoice(getTTSProvider()));
  const voiceTouchedRef = useRef(false);
  const recommendedVoice = useMemo(
    () => getRecommendedVoice(getTTSProvider(), story?.targetAudience),
    [story?.targetAudience],
  );

  // Preselect the recommended voice once the story is known, unless the user already chose one
  useEffect(() => {
    if (!voiceTouchedRef.current) {
      setSelectedVoice(recommendedVoice);
    }
  }, [recommendedVoice]);

  const handleVoiceChange = useCallback((voice: string) => {
    voiceTouchedRef.current = true;
    setSelectedVoice(voice);
  }, []);
  const [includeBackgroundMusic, setIncludeBackgroundMusic] = useState(true);
  const audiobookIdempotencyKeyRef = useRef<string | null>(null);
  const { toasts, removeToast, successWithAction, error: toastError, info: toastInfo } = useToast();
  const isPremium = story?.bookType === 'premium_children';
  const premiumAudio = story?.premiumAudio;
  const premiumRunId = premiumAudio?.runId;
  const premiumTracks = premiumAudio && 'tracks' in premiumAudio ? premiumAudio.tracks : undefined;
  const hasFullAudiobook = premiumAudio && 'duration' in premiumAudio;
  const audioEndpoint = useCallback(
    (index: number) =>
      `/api/stories/${storyId}/audio/${index}${premiumRunId ? `?runId=${premiumRunId}` : ''}`,
    [storyId, premiumRunId],
  );

  // Initialize audio player hook
  const audioChapters = useMemo(
    () =>
      premiumTracks
        ? premiumTracks.map(({ pageNumber, duration }, index) => ({
            chapterTitle: tListenStory('pageTitle', { number: pageNumber }),
            duration,
            audioUri: audioEndpoint(index),
          }))
        : story && hasAudiobook(story.audiobookUri)
          ? getAudioChapters(story.audiobookUri, chapters, (number) =>
              tListenStory('chapterTitle', { number }),
            )
          : [],
    [audioEndpoint, chapters, premiumTracks, story, tListenStory],
  );
  const hasAudio = Boolean(hasFullAudiobook) || audioChapters.length > 0;

  const audioPlayer = useCastAudioPlayer({
    audioEndpoint,
    onError: undefined,
    totalChapters: isPremium ? audioChapters.length : chapters.length,
    castEnabled: Boolean(story) && !isPremium,
    trackingData: {
      story_id: storyId,
      total_chapters: isPremium ? audioChapters.length : chapters.length,
    },
    chapters: audioChapters,
    storyTitle: story?.title ?? '',
  });
  const { cast, ...audioControls } = audioPlayer;
  const { currentlyPlaying, stopAudio } = audioControls;
  useEffect(() => {
    if (hasFullAudiobook && currentlyPlaying !== null) stopAudio(currentlyPlaying);
  }, [currentlyPlaying, hasFullAudiobook, stopAudio]);

  const playAudioWithCastToast = useCallback(
    async (chapterIndex: number) => {
      if (!isPremium && cast?.isCasting) {
        toastInfo(tPublicStoryPage('listen.cast.delayHint'), 5000);
      }
      await audioControls.playAudio(chapterIndex);
    },
    [audioControls, cast?.isCasting, isPremium, tPublicStoryPage, toastInfo],
  );

  const castAwareControls = useMemo(
    () => ({
      ...audioControls,
      playAudio: playAudioWithCastToast,
    }),
    [audioControls, playAudioWithCastToast],
  );

  // Voice preview sample, matched to the story's target audience and locale
  const sampleAudience = useMemo(() => {
    const audiences = Object.values(TargetAudience) as string[];
    return story?.targetAudience && audiences.includes(story.targetAudience)
      ? story.targetAudience
      : TargetAudience.ALL_AGES;
  }, [story?.targetAudience]);
  const assetsBase = process.env.NEXT_PUBLIC_ASSETS_BASE_URL ?? '/';
  const voiceSampleUrl = `${assetsBase}audio/samples/${locale}/${encodeURIComponent(sampleAudience)}/${selectedVoice.toLowerCase()}.mp3`;

  // Voice options for narration - based on configured TTS provider
  const voiceOptions = useMemo(() => {
    const voices = getAvailableVoices();
    return voices.map((voice) => ({
      value: voice.value,
      label: `${tVoices(voice.labelKey)} — ${tVoices(`shorts.${voice.value.toLowerCase()}`)}`,
    }));
  }, [tVoices]);

  useEffect(() => {
    const fetchInitialData = async () => {
      try {
        // Fetch story, user credits, and audiobook pricing in parallel
        const [storyResponse, creditsResponse, pricingResponse] = await Promise.all([
          fetch(`/api/stories/${storyId}`),
          directPayments ? null : fetch('/api/my-credits'),
          directPayments ? null : fetch('/api/pricing'),
        ]);

        // Handle story
        if (storyResponse.ok) {
          const storyData = await storyResponse.json();
          if (
            storyData.story.status !== 'published' ||
            (storyData.story.bookType === 'premium_children' && !storyData.story.premiumRevision)
          ) {
            setError(tErrors('storyNotAvailableYet'));
            return;
          }
          setStory(storyData.story);

          // Set chapters data if available
          if (storyData.chapters) {
            setChapters(storyData.chapters);
          } else {
            console.log('No chapters data in API response');
          }
        } else if (storyResponse.status === 404) {
          setError(tErrors('storyNotFoundGeneric'));
          return;
        } else if (storyResponse.status === 403) {
          setError(tErrors('noPermission'));
          return;
        } else {
          setError(tErrors('failedToLoad'));
          return;
        }

        // Handle credits
        if (creditsResponse?.ok) {
          const creditsData = await creditsResponse.json();
          setUserCredits(creditsData);
        }

        // Handle pricing
        if (pricingResponse?.ok) {
          const pricingData = await pricingResponse.json();
          if (pricingData.success && pricingData.deliveryOptions?.audiobook) {
            setAudiobookCost(pricingData.deliveryOptions.audiobook);
          }
        }
      } catch (error) {
        console.error('Error fetching data:', error);
        setError(tErrors('failedToLoad'));
      } finally {
        setLoading(false);
      }
    };

    if (storyId) {
      fetchInitialData();
    }
  }, [directPayments, storyId, tErrors]);

  useEffect(() => {
    const status = audiobookProgress?.audiobookGenerationStatus;
    if (!status) return;
    if (status === 'generating') setIsGeneratingAudio(true);
    if (
      (status === 'completed' || status === 'failed') &&
      previousProgress.current === 'generating'
    ) {
      setIsGeneratingAudio(false);
      audiobookIdempotencyKeyRef.current = null;
      if (status === 'completed') {
        void fetch(`/api/stories/${storyId}`, { cache: 'no-store' })
          .then((response) => (response.ok ? response.json() : null))
          .then((data) => {
            if (data?.story) setStory(data.story);
            if (data?.chapters) setChapters(data.chapters);
          })
          .catch(console.error);
      }
    }
    previousProgress.current = status;
  }, [audiobookProgress, storyId]);
  const handleGenerateAudiobook = async () => {
    if (directPayments) {
      await directCheckout.purchase({
        kind: 'audiobook',
        storyId,
        body: {
          voice: selectedVoice,
          includeBackgroundMusic,
          premiumRevision: story?.premiumRevision,
        },
      });
      return;
    }
    try {
      setIsGeneratingAudio(true);

      audiobookIdempotencyKeyRef.current ||= crypto.randomUUID();
      const analyticsContext = await getGoogleAnalyticsContext();
      const response = await fetch(`/api/stories/${storyId}/generate-audiobook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': audiobookIdempotencyKeyRef.current,
        },
        body: JSON.stringify({
          voice: selectedVoice,
          includeBackgroundMusic,
          analyticsContext,
          premiumRevision: story?.premiumRevision,
        }),
      });

      if (response.ok) {
        const result = await response.json();
        if (typeof result?.adEventId === 'string' && result.adEventId) {
          const runId = typeof result.runId === 'string' ? result.runId : '';
          trackOpenAiAdsEvent({
            ...conversions.audiobookRequested(runId),
            eventId: result.adEventId,
          });
        }
        previousProgress.current = 'generating';
        await refreshProgress();

        // Update user credits if provided
        if (result.newBalance !== undefined && userCredits) {
          setUserCredits((prev) => (prev ? { ...prev, currentBalance: result.newBalance } : prev));
        }

        // Start polling for updates
      } else {
        const errorData = await response.json();
        audiobookIdempotencyKeyRef.current = null;
        if (response.status === 402) {
          // Insufficient credits
          throw new Error(
            tListenStory('needMoreCreditsGenerate', { shortfall: errorData.shortfall }),
          );
        } else if (errorData.error === 'premium_edition_unavailable') {
          throw new Error(tErrors('storyNotAvailableYet'));
        } else if (errorData.error === 'premium_audiobook_other_edition_running') {
          throw new Error(tListenStory('tryAgainLater'));
        } else {
          throw new Error(errorData.error || tListenStory('generationFailed'));
        }
      }
    } catch (error) {
      console.error('Error generating audiobook:', error);
      setIsGeneratingAudio(false);

      if (error instanceof Error) {
        toastError(tErrors('failedToStartAudiobook') + ': ' + error.message);
      } else {
        toastError(tErrors('failedToStartAudiobook') + '. ' + tListenStory('tryAgainLater'));
      }
    }
  };

  const directAudiobookControls = (label: string, detail: string) => (
    <div className="space-y-3">
      <CheckoutPrice {...directCheckout} />
      <button
        type="button"
        className="btn btn-primary w-full"
        onClick={handleGenerateAudiobook}
        disabled={
          !directCheckout.quote ||
          directCheckout.busy ||
          (!retryDispatch && (!audiobookProgress || progressError))
        }
      >
        {directPayments ? (
          <CheckoutActionLabel quote={directCheckout.quote} fallback={label} />
        ) : (
          label
        )}
      </button>
      <p className="text-sm text-base-content/60">
        {retryDispatch ? tRecovery('dispatchReady') : detail}
      </p>
    </div>
  );

  const navigateToRead = () => {
    router.push(`/${locale}/stories/read/${storyId}`);
  };

  const navigateToEdit = () => {
    router.push(`/${locale}/stories/edit/${storyId}`);
  };

  const navigateToPrint = () => {
    router.push(`/${locale}/stories/print/${storyId}`);
  };

  const navigateToPricing = () => {
    router.push(`/${locale}/pricing#buy-credits`);
  };

  const handleDownload = () => {
    setShowSelfPrintModal(true);
  };

  const handleDuplicate = async () => {
    try {
      const resp = await fetch(`/api/my-stories/${storyId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Do not send locale when duplicating; language remains original.
        body: JSON.stringify({ action: 'duplicate' }),
      });
      if (!resp.ok) throw new Error(`Duplicate failed: ${resp.status}`);
      const data = await resp.json();
      const newId = data?.story?.storyId || data?.storyId;
      const link = `/${locale}/stories/read/${newId}`;
      successWithAction(
        tActions('duplicateSuccess', { default: 'Story duplicated successfully' }),
        tActions('open'),
        link,
      );
    } catch (e) {
      console.error('Error duplicating story:', e);
      toastError(tActions('tryAgain'));
    }
  };

  if (loading) {
    return (
      <div className="container mx-auto px-4 py-8">
        <div className="flex justify-center items-center min-h-96">
          <span className="loading loading-spinner loading-lg"></span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-base-100">
      <Show when="signed-out">
        <div className="container mx-auto px-4 py-8">
          <div className="text-center space-y-6">
            <h1 className="text-4xl font-bold">{tListenStory('accessRestricted')}</h1>
            <p className="text-lg text-gray-600">{tListenStory('needSignInToListen')}</p>
            <div className="space-x-4">
              <SignInLink href={`/${locale}/sign-in`} className="btn btn-primary">
                {tActions('signIn')}
              </SignInLink>
              <RegistrationLink href={`/${locale}/sign-up`} className="btn btn-outline">
                {tActions('createAccount')}
              </RegistrationLink>
            </div>
          </div>
        </div>
      </Show>

      <Show when="signed-in">
        {error ? (
          <div className="container mx-auto px-4 py-8">
            <div className="text-center space-y-6">
              <div className="alert alert-error">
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
              <button
                onClick={() => router.push(`/${locale}/my-stories`)}
                className="btn btn-primary"
              >
                {tActions('backToMyStories')}
              </button>
            </div>
          </div>
        ) : story ? (
          <div>
            {/* Action Bar */}
            <div className="relative z-[80] overflow-visible bg-base-200 border-b border-base-300 px-1 py-3 sm:px-4 print:hidden">
              <div className="max-w-6xl mx-auto flex items-center justify-between gap-1 sm:gap-2 max-sm:[&_.btn-sm]:px-2">
                <button
                  aria-label={tActions('backToMyStories')}
                  onClick={() => router.push(`/${locale}/my-stories`)}
                  className="btn btn-ghost btn-sm"
                >
                  <ArrowLeft className="w-4 h-4 sm:mr-2" />
                  <span className="hidden sm:inline">{tActions('backToMyStories')}</span>
                </button>

                <div className="flex min-w-0 flex-wrap items-center justify-end gap-1 sm:gap-2">
                  <button
                    aria-label={tActions('read')}
                    onClick={navigateToRead}
                    className="btn btn-ghost btn-sm"
                  >
                    <BookOpen className="w-4 h-4" />
                    <span className="hidden sm:inline sm:ml-2">{tActions('read')}</span>
                  </button>

                  <button
                    aria-label={tActions('listen')}
                    className="btn btn-ghost btn-sm btn-active"
                  >
                    <Volume2 className="w-4 h-4" />
                    <span className="hidden sm:inline sm:ml-2">{tActions('listen')}</span>
                  </button>

                  {!isPremium && (
                    <>
                      <button
                        aria-label={tActions('edit')}
                        onClick={navigateToEdit}
                        className="btn btn-ghost btn-sm"
                      >
                        <Edit3 className="w-4 h-4" />
                        <span className="hidden sm:inline sm:ml-2">{tActions('edit')}</span>
                      </button>

                      <StoryPrintActions onPrint={navigateToPrint} onDownload={handleDownload} />

                      <button
                        aria-label={tActions('share')}
                        onClick={() => setShowShareModal(true)}
                        className="btn btn-ghost btn-sm"
                      >
                        <Share2 className="w-4 h-4" />
                        <span className="hidden sm:inline sm:ml-2">{tActions('share')}</span>
                      </button>

                      <button
                        aria-label={tActions('duplicate')}
                        onClick={handleDuplicate}
                        className="btn btn-ghost btn-sm"
                      >
                        <Copy className="w-4 h-4" />
                        <span className="hidden sm:inline sm:ml-2">{tActions('duplicate')}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Audio Listening Content */}
            <div className="container mx-auto px-4 pt-4 pb-6 sm:pt-6">
              <div className="max-w-4xl mx-auto">
                <div className="card bg-base-100 shadow-xl">
                  <div className="card-body">
                    <h2 className="card-title text-2xl mb-6">
                      <Volume2 className="w-6 h-6 mr-2" />
                      {hasAudio
                        ? tListenStory('listenToStory', { title: story.title })
                        : tListenStory('bringToLife', { title: story.title })}
                    </h2>

                    {hasAudio ? (
                      <div className="space-y-6">
                        {hasFullAudiobook ? (
                          <PremiumAudiobookPlayer
                            key={premiumRunId}
                            src={audioEndpoint(0)}
                            storyId={storyId}
                          />
                        ) : (
                          <AudioChapterList
                            chapters={audioChapters}
                            {...castAwareControls}
                            castControls={isPremium ? undefined : cast}
                            showTrackIndex={!isPremium}
                          />
                        )}

                        {progressError && !isGeneratingAudio && (
                          <div role="alert" className="text-center">
                            <p>{tProgress('errors.failedToLoad')}</p>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => void refreshProgress()}
                            >
                              {tProgress('checkAgain')}
                            </button>
                          </div>
                        )}
                        {isGeneratingAudio && (
                          <AudiobookProgressPanel
                            progress={audiobookProgress}
                            error={progressError}
                            refresh={refreshProgress}
                          />
                        )}
                        {audiobookProgress?.audiobookGenerationStatus === 'failed' && (
                          <p role="alert">{tListenStory('generationFailed')}</p>
                        )}
                        {/* Re-narrate Section */}
                        <div className="divider"></div>
                        <div className="card bg-base-200 shadow-md">
                          <div className="card-body">
                            <div className="text-center space-y-4">
                              <h3 className="card-title text-lg mb-4 justify-center">
                                <Volume2 className="w-5 h-5 mr-2" />
                                {tListenStory('wantNewNarration')}
                              </h3>
                              <p className="text-base-content/70 mb-4">
                                {tListenStory('newNarrationDescription')}
                              </p>

                              {(!isGeneratingAudio || retryDispatch) &&
                                (directPayments || (audiobookCost && userCredits)) && (
                                  <div className="space-y-6 max-w-md mx-auto">
                                    {/* Voice Selection */}
                                    <VoiceSelector
                                      selectedVoice={selectedVoice}
                                      onVoiceChange={handleVoiceChange}
                                      voiceOptions={voiceOptions}
                                      tVoices={tVoices}
                                      sampleUrl={voiceSampleUrl}
                                    />

                                    {/* Background Music Toggle */}
                                    <div className="form-control">
                                      <label className="label cursor-pointer justify-center gap-3">
                                        <span className="label-text font-medium">
                                          {tListenStory('includeBackgroundMusic')}
                                        </span>
                                        <input
                                          type="checkbox"
                                          className="toggle toggle-primary"
                                          checked={includeBackgroundMusic}
                                          onChange={(e) =>
                                            setIncludeBackgroundMusic(e.target.checked)
                                          }
                                        />
                                      </label>
                                      <p className="text-sm text-base-content/60 text-center">
                                        {tListenStory('backgroundMusicDescription')}
                                      </p>
                                    </div>

                                    {directPayments
                                      ? directAudiobookControls(
                                          tListenStory('narrateStoryAgain'),
                                          `${tListenStory('replaceCurrentNarration')} ${tListenStory('narrationTime')}`,
                                        )
                                      : audiobookCost &&
                                        userCredits && (
                                          <>
                                            <div className="grid grid-cols-2 gap-3 text-center">
                                              <div>
                                                <div className="text-sm text-base-content/70">
                                                  {tListenStory('cost')}
                                                </div>
                                                <div className="text-base font-bold">
                                                  {audiobookCost.credits}{' '}
                                                  {tCreditsDisplay('credits')}
                                                </div>
                                              </div>
                                              <div>
                                                <div className="text-sm text-base-content/70">
                                                  {tListenStory('yourBalance')}
                                                </div>
                                                <div className="text-base font-bold">
                                                  {userCredits.currentBalance}{' '}
                                                  {tCreditsDisplay('credits')}
                                                </div>
                                              </div>
                                            </div>

                                            {userCredits.currentBalance >= audiobookCost.credits ? (
                                              <div className="space-y-2">
                                                <button
                                                  onClick={handleGenerateAudiobook}
                                                  className="btn btn-secondary btn-wide"
                                                  disabled={
                                                    isGeneratingAudio ||
                                                    !audiobookProgress ||
                                                    progressError
                                                  }
                                                >
                                                  <Volume2 className="w-4 h-4 mr-2" />
                                                  {tListenStory('narrateStoryAgain')}
                                                </button>
                                                <p className="text-sm text-base-content/60">
                                                  {tListenStory('replaceCurrentNarration')}{' '}
                                                  {tListenStory('narrationTime')}
                                                </p>
                                              </div>
                                            ) : (
                                              <div className="space-y-2">
                                                <div className="alert alert-warning">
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
                                                      d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.5 0L3.732 16.5c-.77.833.192 2.5 1.732 2.5z"
                                                    />
                                                  </svg>
                                                  <span>
                                                    {tListenStory('needMoreCredits', {
                                                      credits:
                                                        audiobookCost.credits -
                                                        userCredits.currentBalance,
                                                    })}
                                                  </span>
                                                </div>
                                                <button
                                                  onClick={navigateToPricing}
                                                  className="btn btn-secondary btn-wide"
                                                >
                                                  <CreditCard className="w-4 h-4 mr-2" />
                                                  {tListenStory('buyMoreCredits')}
                                                </button>
                                              </div>
                                            )}
                                          </>
                                        )}
                                  </div>
                                )}

                              {!directPayments && (!audiobookCost || !userCredits) && (
                                <div className="alert alert-info max-w-md mx-auto">
                                  <span className="loading loading-spinner loading-sm"></span>
                                  <span>{tListenStory('loadingPricing')}</span>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : isGeneratingAudio && !retryDispatch ? (
                      <AudiobookProgressPanel
                        progress={audiobookProgress}
                        error={progressError}
                        refresh={refreshProgress}
                      />
                    ) : (
                      <div className="text-center py-8">
                        {audiobookProgress?.audiobookGenerationStatus === 'failed' && (
                          <p role="alert">{tListenStory('generationFailed')}</p>
                        )}
                        {progressError && (
                          <AudiobookProgressPanel
                            progress={audiobookProgress}
                            error={progressError}
                            refresh={refreshProgress}
                          />
                        )}
                        <Volume2 className="w-10 h-10 mx-auto mb-3 text-base-content/30" />
                        <h3 className="text-xl font-semibold mb-2">
                          {tListenStory('convertYourStory')}
                        </h3>
                        <p className="text-base text-base-content/70 mb-6">
                          {tListenStory('convertDescription')}
                        </p>

                        {/* Show pricing and action */}
                        {(directPayments || (audiobookCost && userCredits)) && (
                          <div className="max-w-md mx-auto space-y-6">
                            {/* Voice Selection */}
                            <VoiceSelector
                              selectedVoice={selectedVoice}
                              onVoiceChange={handleVoiceChange}
                              voiceOptions={voiceOptions}
                              tVoices={tVoices}
                              sampleUrl={voiceSampleUrl}
                            />

                            {/* Background Music Toggle */}
                            <div className="form-control">
                              <label className="label cursor-pointer justify-center gap-3">
                                <span className="label-text font-medium">
                                  {tListenStory('includeBackgroundMusic')}
                                </span>
                                <input
                                  type="checkbox"
                                  className="toggle toggle-primary"
                                  checked={includeBackgroundMusic}
                                  onChange={(e) => setIncludeBackgroundMusic(e.target.checked)}
                                />
                              </label>
                              <p className="text-sm text-base-content/60 text-center">
                                {tListenStory('backgroundMusicDescription')}
                              </p>
                            </div>

                            {directPayments
                              ? directAudiobookControls(
                                  tListenStory('createAudiobook'),
                                  `${tListenStory('reNarrateLater')} ${tListenStory('narrationTime')}`,
                                )
                              : audiobookCost &&
                                userCredits && (
                                  <>
                                    <div className="grid grid-cols-2 gap-3 text-center">
                                      <div>
                                        <div className="text-sm text-base-content/70">
                                          {tListenStory('cost')}
                                        </div>
                                        <div className="text-base font-bold">
                                          {audiobookCost.credits} {tCreditsDisplay('credits')}
                                        </div>
                                      </div>
                                      <div>
                                        <div className="text-sm text-base-content/70">
                                          {tListenStory('yourBalance')}
                                        </div>
                                        <div className="text-base font-bold">
                                          {userCredits.currentBalance} {tCreditsDisplay('credits')}
                                        </div>
                                      </div>
                                    </div>

                                    {userCredits.currentBalance >= audiobookCost.credits ? (
                                      <div className="space-y-2">
                                        <button
                                          onClick={handleGenerateAudiobook}
                                          className="btn btn-primary btn-lg w-full"
                                          disabled={
                                            isGeneratingAudio || !audiobookProgress || progressError
                                          }
                                        >
                                          <Volume2 className="w-5 h-5 mr-2" />
                                          {tListenStory('createAudiobook')}
                                        </button>
                                        <p className="text-sm text-base-content/60">
                                          {tListenStory('narrationTime')}{' '}
                                          {tListenStory('reNarrateLater')}
                                        </p>
                                      </div>
                                    ) : (
                                      <div className="space-y-2">
                                        <div className="alert alert-warning">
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
                                              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.5 0L3.732 16.5c-.77.833.192 2.5 1.732 2.5z"
                                            />
                                          </svg>
                                          <span>
                                            {tListenStory('needMoreCredits', {
                                              credits:
                                                audiobookCost.credits - userCredits.currentBalance,
                                            })}
                                          </span>
                                        </div>
                                        <button
                                          onClick={navigateToPricing}
                                          className="btn btn-secondary btn-lg w-full"
                                        >
                                          <CreditCard className="w-5 h-5 mr-2" />
                                          {tListenStory('buyMoreCredits')}
                                        </button>
                                      </div>
                                    )}
                                  </>
                                )}
                          </div>
                        )}

                        {!directPayments && (!audiobookCost || !userCredits) && (
                          <div className="max-w-md mx-auto">
                            <div className="alert alert-info">
                              <span className="loading loading-spinner loading-sm"></span>
                              <span>{tListenStory('loadingPricing')}</span>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </Show>

      {/* Share Modal */}
      {story && (
        <ShareModal
          isOpen={showShareModal}
          onClose={() => setShowShareModal(false)}
          storyId={story.storyId}
          storyTitle={story.title}
        />
      )}

      {story && (
        <SelfPrintModal
          isOpen={showSelfPrintModal}
          storyId={story.storyId}
          storyTitle={story.title}
          onClose={() => setShowSelfPrintModal(false)}
        />
      )}
      {/* Toasts */}
      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </div>
  );
}
