'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Image from 'next/image';
import { toAbsoluteImageUrl } from '@/utils/image-url';
import { getLogoForGraphicalStyle } from '@/utils/logo-mapping';
import { buildAuthEntryPath } from '@/lib/auth-return';
import RegistrationLink, { SignInLink } from '@/components/RegistrationLink';
import { buildStoryAuthReturnSearch } from '@/lib/campaign-context';
import PremiumBookReader from '@/components/PremiumBookReader';
import QualifiedShareOpen from '@/components/QualifiedShareOpen';
import { AudioChapterList, useAudioPlayer } from '@/components/AudioPlayer';
import PremiumAudiobookPlayer from '@/components/AudioPlayer/PremiumAudiobookPlayer';
import type { PremiumBookReaderData } from '@/lib/premium-children-book/reader';
import type { PremiumAudioMetadata } from '@/lib/premium-children-book/audiobook';

interface StoryPreview {
  title: string;
  synopsis: string;
  authorName: string;
  coverUri?: string;
  targetAudience?: string;
  graphicalStyle?: string;
}

interface ApiResponse {
  success: boolean;
  requiresAuth?: boolean;
  storyPreview?: StoryPreview;
  accessLevel?: string;
  redirectUrl?: string;
  error?: string;
  premiumBook?: PremiumBookReaderData;
  premiumAudio?: PremiumAudioMetadata;
  storyId?: string;
}

function SharedPremiumAudio({
  token,
  audio,
  storyId,
}: {
  token: string;
  audio: PremiumAudioMetadata;
  storyId?: string;
}) {
  const tActions = useTranslations('Actions');
  const tListenStory = useTranslations('ListenStory');
  const audioEndpoint = useCallback(
    (index: number) =>
      `/api/share/${encodeURIComponent(token)}/audio/${index}?runId=${audio.runId}`,
    [token, audio.runId],
  );
  const tracks = 'tracks' in audio ? audio.tracks : [];
  const player = useAudioPlayer({ audioEndpoint, totalChapters: tracks.length });

  return (
    <details className="mx-auto max-w-6xl px-4 pt-4">
      <summary className="btn btn-outline">{tActions('listen')}</summary>
      <div className="pt-3">
        {'duration' in audio ? (
          <PremiumAudiobookPlayer src={audioEndpoint(0)} storyId={storyId} />
        ) : (
          <AudioChapterList
            chapters={tracks.map(({ pageNumber, duration }, index) => ({
              chapterTitle: tListenStory('pageTitle', { number: pageNumber }),
              duration,
              audioUri: audioEndpoint(index),
            }))}
            {...player}
            showTrackIndex={false}
          />
        )}
      </div>
    </details>
  );
}

export default function SharedStoryPageClient() {
  const params = useParams<{ token?: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const locale = useLocale();
  const tSharedStoryPage = useTranslations('SharedStoryPage');
  const tStoryReader = useTranslations('StoryReader');
  const tAuth = useTranslations('Auth');
  const tActions = useTranslations('Actions');
  const token = (params?.token as string | undefined) ?? '';

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [storyPreview, setStoryPreview] = useState<StoryPreview | null>(null);
  const [premiumShare, setPremiumShare] = useState<{
    token: string;
    book: PremiumBookReaderData;
    audio?: PremiumAudioMetadata;
    storyId?: string;
  }>();
  const [requiresAuth, setRequiresAuth] = useState(false);
  const [accessLevel, setAccessLevel] = useState<string>('');

  const preservedSearch = useMemo(
    () => buildStoryAuthReturnSearch(searchParams).toString(),
    [searchParams],
  );
  const sharedStoryPath = useMemo(
    () => `/${locale}/s/${token}${preservedSearch ? `?${preservedSearch}` : ''}`,
    [locale, preservedSearch, token],
  );

  useEffect(() => {
    if (!token) return;

    const controller = new AbortController();
    const accessSharedStory = async () => {
      try {
        const response = await fetch(
          `/api/share/${token}${searchParams.get('utm_campaign') === 'story_share' ? '?utm_campaign=story_share' : ''}`,
          { cache: 'no-store', signal: controller.signal },
        );
        const result: ApiResponse = await response.json();
        if (controller.signal.aborted) return;
        setPremiumShare(
          result.success && result.premiumBook
            ? {
                token,
                book: result.premiumBook,
                audio: result.premiumAudio,
                storyId: result.storyId,
              }
            : undefined,
        );

        if (result.success && result.redirectUrl) {
          // Normalize legacy redirect (if old format /stories/<id>) to /stories/read/<id>
          let target = result.redirectUrl;
          const legacyMatch = target.match(/^\/stories\/([^\/\?]+)(.*)$/);
          if (legacyMatch && !target.startsWith('/stories/read/')) {
            const id = legacyMatch[1];
            const suffix = legacyMatch[2] || '';
            target = `/stories/read/${id}${suffix}`;
          }
          router.push(
            `/${locale}${target}${preservedSearch ? `${target.includes('?') ? '&' : '?'}${preservedSearch}` : ''}`,
          );
        } else if (result.requiresAuth && result.storyPreview) {
          // Show preview for unauthenticated users
          setStoryPreview(result.storyPreview);
          setRequiresAuth(true);
          setAccessLevel(result.accessLevel || '');
        } else if (response.status === 410) {
          setError(tSharedStoryPage('errors.linkExpiredOrRevoked'));
        } else if (!response.ok || result.error) {
          setError(tSharedStoryPage('errors.failedToAccess'));
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Error accessing shared story', {
          errorType: err instanceof Error ? err.name : 'UnknownError',
        });
        setError(tSharedStoryPage('errors.failedToAccess'));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    void accessSharedStory();
    return () => controller.abort();
  }, [token, router, locale, preservedSearch, searchParams, tSharedStoryPage]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center space-y-4">
          <Loader2 className="animate-spin text-4xl text-primary mx-auto" />
          <h2 className="text-xl font-semibold">{tSharedStoryPage('loading.title')}</h2>
          <p className="text-gray-600">{tSharedStoryPage('loading.subtitle')}</p>
        </div>
      </div>
    );
  }

  if (premiumShare?.token === token) {
    return (
      <>
        {premiumShare.audio && (
          <SharedPremiumAudio
            key={premiumShare.audio.runId}
            token={token}
            audio={premiumShare.audio}
            storyId={premiumShare.storyId}
          />
        )}
        <PremiumBookReader book={premiumShare.book} shareStoryId={premiumShare.storyId} />
        {premiumShare.storyId && <QualifiedShareOpen storyId={premiumShare.storyId} />}
      </>
    );
  }

  if (requiresAuth && storyPreview) {
    // Build a safe redirect param so that after sign-in/up user returns to this shared story
    const signInUrl = buildAuthEntryPath(locale, 'sign-in', sharedStoryPath);
    const signUpUrl = buildAuthEntryPath(locale, 'sign-up', sharedStoryPath);
    const logoUrl = getLogoForGraphicalStyle(storyPreview.graphicalStyle);

    return (
      <div className="min-h-screen bg-base-100">
        <QualifiedShareOpen />
        <div className="container mx-auto px-4 py-8 max-w-4xl">
          <div className="text-center space-y-8">
            {/* Story Preview Section */}
            <div className="space-y-6">
              <h1 className="text-4xl font-bold text-gray-900">{storyPreview.title}</h1>

              {/* Cover Image */}
              {storyPreview.coverUri && toAbsoluteImageUrl(storyPreview.coverUri) && (
                <div className="flex justify-center">
                  <div className="relative">
                    <Image
                      src={toAbsoluteImageUrl(storyPreview.coverUri)!}
                      alt={`${storyPreview.title} - Book Cover`}
                      className="rounded-lg shadow-lg max-w-sm w-full h-auto"
                      width={400}
                      height={600}
                      priority
                    />
                  </div>
                </div>
              )}

              {/* Author Name */}
              <p className="text-xl text-gray-700">
                {tStoryReader('byAuthor', { authorName: storyPreview.authorName })}
              </p>

              {/* Synopsis */}
              {storyPreview.synopsis && (
                <div className="bg-base-200 rounded-lg p-6 text-left max-w-2xl mx-auto">
                  <h3 className="text-lg font-semibold mb-3">{tStoryReader('synopsis')}</h3>
                  <p className="text-gray-700 leading-relaxed">{storyPreview.synopsis}</p>
                </div>
              )}
            </div>

            {/* Authentication Required Section */}
            <div className="bg-base-200 rounded-lg p-8 space-y-6">
              <div className="space-y-4">
                <h2 className="text-2xl font-bold text-gray-900">
                  {accessLevel === 'edit'
                    ? tSharedStoryPage('auth.signInToEdit')
                    : tSharedStoryPage('auth.signInToRead')}
                </h2>
                <p className="text-gray-600 text-lg">
                  {accessLevel === 'edit'
                    ? tSharedStoryPage('auth.createAccountToCollaborate')
                    : tSharedStoryPage('auth.createAccountToReadFull')}
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
                <SignInLink href={signInUrl} className="btn btn-primary btn-lg px-8">
                  {tAuth('signIn')}
                </SignInLink>
                <RegistrationLink href={signUpUrl} className="btn btn-outline btn-lg px-8">
                  {tAuth('createAccount')}
                </RegistrationLink>
              </div>
            </div>

            {/* Mythoria Branding */}
            <div className="space-y-4">
              <p className="text-gray-600">{tStoryReader('craftedWith')}</p>
              <Image
                src={logoUrl}
                alt="Mythoria Logo"
                className="mx-auto max-w-xs w-full h-auto"
                width={300}
                height={150}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center space-y-4 max-w-md mx-auto px-4">
          <AlertCircle className="text-4xl text-red-500 mx-auto" />
          <h2 className="text-xl font-semibold text-gray-900">
            {tSharedStoryPage('errors.unableToAccess')}
          </h2>
          <p className="text-gray-600">{error}</p>

          <div className="space-y-2">
            <button onClick={() => window.location.reload()} className="btn btn-outline btn-sm">
              {tActions('tryAgain')}
            </button>
            <div>
              <a href={`/${locale}`} className="btn btn-primary btn-sm">
                {tActions('goToHomepage')}
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }
  // This shouldn't normally be reached as we redirect on success
  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="text-center space-y-4">
        <Loader2 className="animate-spin text-4xl text-primary mx-auto" />
        <h2 className="text-xl font-semibold">{tSharedStoryPage('redirecting')}</h2>
      </div>
    </div>
  );
}
