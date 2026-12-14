'use client';

import { useEffect, useState } from 'react';
import { Show } from '@clerk/nextjs';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  AlertCircle,
  Calendar,
  ChevronDown,
  Download,
  Edit3,
  Eye,
  Loader2,
  Printer,
  Tag,
  User,
  Volume2,
} from 'lucide-react';
import { SelfPrintModal } from '@/components/self-print/SelfPrintModal';
import { FeaturedStoryPdfDownloadModal } from '@/components/public-story/FeaturedStoryPdfDownloadModal';
import PublicStoryRating from '@/components/PublicStoryRating';
import StoryReader from '@/components/StoryReader';
import { formatDate } from '@/utils/date';
import styles from './PublicStoryPageClient.module.css';
import { buildAuthEntryPath } from '@/lib/auth-return';

export interface PublicStoryChapter {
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

export interface PublicStoryData {
  success: boolean;
  story: {
    storyId: string;
    title: string;
    authorName: string;
    synopsis?: string;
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
    novelStyle?: string;
    plotDescription?: string;
    createdAt: string;
    isPublic: boolean;
    dedicationMessage?: string;
    coverUri?: string;
    backcoverUri?: string;
    slug?: string;
    hasAudio?: boolean;
    hasFreePdfDownloads: boolean;
  };
  chapters: PublicStoryChapter[];
  accessLevel: 'public';
  error?: string;
}

export default function PublicStoryPageClient({ initialData }: { initialData: PublicStoryData }) {
  const params = useParams();
  const locale = useLocale();
  const tPublicStoryPage = useTranslations('PublicStoryPage');
  const tActions = useTranslations('Actions');
  const tGetInspiredPage = useTranslations('GetInspiredPage');
  const slug = Array.isArray(params?.slug)
    ? (params?.slug[0] ?? '')
    : ((params?.slug as string | undefined) ?? '');

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<PublicStoryData | null>(initialData);
  const [error, setError] = useState<string | null>(null);
  const [showSelfPrintModal, setShowSelfPrintModal] = useState(false);
  const [showFeaturedPdfModal, setShowFeaturedPdfModal] = useState(false);
  const [isSynopsisOpen, setIsSynopsisOpen] = useState(false);

  useEffect(() => {
    if (!slug || data) return;
    const fetchPublicStory = async () => {
      try {
        const response = await fetch(`/api/p/${slug}`);

        if (!response.ok) {
          const errorText = await response.text();
          console.error('[Public Page] Response error:', errorText);
          throw new Error(`HTTP error! status: ${response.status}, message: ${errorText}`);
        }

        const result = await response.json();
        console.log('[Public Page] Response data:', result);
        if (result.success) {
          // Story data fetched successfully
          setData(result);
        } else {
          console.error('[Public Page] API returned error:', result.error);
          setError(result.error || tPublicStoryPage('errors.notFound'));
        }
      } catch (err) {
        console.error('[Public Page] Error fetching public story:', err);
        const errorMessage = err instanceof Error ? err.message : 'Unknown error';
        setError(`${tPublicStoryPage('errors.failedToLoadStory')}: ${errorMessage}`);
      } finally {
        setLoading(false);
      }
    };

    fetchPublicStory();
  }, [data, slug, tPublicStoryPage]);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(min-width: 640px)');
    const syncSynopsisDisclosure = () => {
      setIsSynopsisOpen(mediaQuery.matches);
    };

    syncSynopsisDisclosure();
    mediaQuery.addEventListener('change', syncSynopsisDisclosure);

    return () => {
      mediaQuery.removeEventListener('change', syncSynopsisDisclosure);
    };
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center space-y-4">
          <Loader2 className="animate-spin text-4xl text-primary mx-auto" />
          <h2 className="text-xl font-semibold">{tPublicStoryPage('loading.title')}</h2>
          <p className="text-gray-600">{tPublicStoryPage('loading.subtitle')}</p>
        </div>
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center space-y-4 max-w-md mx-auto px-4">
          <AlertCircle className="text-4xl text-red-500 mx-auto" />
          <h2 className="text-xl font-semibold text-gray-900">
            {tPublicStoryPage('errors.notFound')}
          </h2>
          <p className="text-gray-600">{error || tPublicStoryPage('errors.notFoundDesc')}</p>

          <div className="space-y-2">
            <a href={`/${locale}`} className="btn btn-primary btn-sm">
              {tActions('goToHomepage')}
            </a>
          </div>
        </div>
      </div>
    );
  }

  const { story } = data;
  const openSelfPrintModal = () => setShowSelfPrintModal(true);
  const openFeaturedPdfModal = () => setShowFeaturedPdfModal(true);

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <div className="bg-white shadow-sm border-b">
        <div className="container mx-auto px-4 py-6">
          <div className="max-w-4xl mx-auto">
            <div className="flex flex-col gap-4">
              {/* Title */}
              <h1 className="text-3xl font-bold text-gray-900">{story.title}</h1>

              {/* Actions - Mobile responsive layout */}
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                {/* Tags and Action Buttons */}
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={`/${locale}/stories/print/${story.storyId}`}
                    className="btn btn-primary btn-sm flex items-center gap-2 text-xs sm:text-sm"
                  >
                    <Printer className="w-3 h-3 sm:w-4 sm:h-4" />
                    <span className="hidden min-[480px]:inline">
                      {tPublicStoryPage('actions.orderPrint')}
                    </span>
                    <span className="min-[480px]:hidden">{tPublicStoryPage('actions.print')}</span>
                  </a>
                  {story.hasFreePdfDownloads ? (
                    <button
                      className="btn btn-outline btn-sm flex items-center gap-2 text-xs sm:text-sm"
                      onClick={openFeaturedPdfModal}
                    >
                      <Download className="w-3 h-3 sm:w-4 sm:h-4" />
                      <span>{tPublicStoryPage('actions.downloadPdf')}</span>
                    </button>
                  ) : (
                    <>
                      <Show when="signed-in">
                        <button
                          className="btn btn-outline btn-sm flex items-center gap-2 text-xs sm:text-sm"
                          onClick={openSelfPrintModal}
                        >
                          <Download className="w-3 h-3 sm:w-4 sm:h-4" />
                          <span>{tPublicStoryPage('actions.downloadPdf')}</span>
                        </button>
                      </Show>
                      <Show when="signed-out">
                        <a
                          href={buildAuthEntryPath(locale, 'sign-in', `/${locale}/p/${slug}`)}
                          className="btn btn-outline btn-sm flex items-center gap-2 text-xs sm:text-sm"
                        >
                          <Download className="w-3 h-3 sm:w-4 sm:h-4" />
                          <span>{tPublicStoryPage('actions.signInToDownloadPdf')}</span>
                        </a>
                      </Show>
                    </>
                  )}
                  {story.hasAudio && (
                    <a
                      href={`/${locale}/p/${slug}/listen`}
                      className="btn btn-secondary btn-sm flex items-center gap-2 text-xs sm:text-sm"
                    >
                      <Volume2 className="w-3 h-3 sm:w-4 sm:h-4" />
                      <span className="hidden min-[480px]:inline">
                        {tPublicStoryPage('actions.listen')}
                      </span>
                      <span className="min-[480px]:hidden">
                        {tPublicStoryPage('actions.listenMobile')}
                      </span>
                    </a>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-sm text-gray-600 mt-4">
              <div className="flex items-center gap-1">
                <User />
                <span>
                  {tPublicStoryPage('labels.by')}{' '}
                  {story.authorName || tPublicStoryPage('labels.unknownAuthor')}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <Calendar />
                <span>{formatDate(story.createdAt, { locale })}</span>
              </div>
              {story.targetAudience && (
                <div className="flex items-center gap-1">
                  <Tag />
                  <span>
                    {tGetInspiredPage(`targetAudience.${story.targetAudience}`) ||
                      story.targetAudience.replace('_', ' ')}
                  </span>
                </div>
              )}

              {story.graphicalStyle && (
                <div className="flex items-center gap-1">
                  <Eye />
                  <span>
                    {tGetInspiredPage(`graphicalStyle.${story.graphicalStyle}`) ||
                      story.graphicalStyle.replace('_', ' ')}
                  </span>
                </div>
              )}

              {story.novelStyle && (
                <div className="flex items-center gap-1">
                  <Tag />
                  <span>
                    {tGetInspiredPage(`novelStyle.${story.novelStyle}`) ||
                      story.novelStyle.replace('_', ' ')}
                  </span>
                </div>
              )}
            </div>

            {(story.synopsis || story.plotDescription) && (
              <div className={`${styles.synopsisPanel} mt-4`}>
                <button
                  type="button"
                  className={styles.synopsisToggle}
                  aria-expanded={isSynopsisOpen}
                  aria-controls="story-synopsis"
                  onClick={() => setIsSynopsisOpen((open) => !open)}
                >
                  <span className={styles.synopsisTitle}>
                    {tPublicStoryPage('labels.synopsis')}
                  </span>
                  <ChevronDown
                    className={`${styles.synopsisChevron} h-5 w-5 ${
                      isSynopsisOpen ? styles.synopsisChevronOpen : ''
                    }`}
                    aria-hidden="true"
                  />
                </button>
                <div
                  id="story-synopsis"
                  className={`${styles.synopsisContent} ${
                    isSynopsisOpen ? '' : styles.synopsisContentCollapsed
                  }`}
                >
                  <p className={styles.synopsisBody}>{story.synopsis || story.plotDescription}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Story Content */}
      <div className="py-6">
        {data?.chapters && data.chapters.length > 0 ? (
          <StoryReader
            storyId={story.storyId}
            story={{
              title: story.title,
              authorName: story.authorName,
              dedicationMessage: story.dedicationMessage,
              targetAudience: story.targetAudience,
              graphicalStyle: story.graphicalStyle,
              coverUri: story.coverUri,
              backcoverUri: story.backcoverUri,
              hasAudio: story.hasAudio,
            }}
            chapters={data.chapters}
            currentChapter={0} // Start at first page/cover
          />
        ) : (
          <div className="container mx-auto px-4">
            <div className="max-w-4xl mx-auto">
              <div className="bg-white rounded-lg shadow-sm border p-8 text-center">
                <AlertCircle className="text-4xl text-gray-400 mx-auto mb-4" />
                <h3 className="text-lg font-medium text-gray-900 mb-2">
                  {tPublicStoryPage('errors.contentNotAvailable')}
                </h3>
                <p className="text-gray-600">
                  {tPublicStoryPage('errors.contentNotAvailableDesc')}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Story Complete CTAs */}
        <div className="container mx-auto px-4 mt-8">
          <div className="max-w-4xl mx-auto">
            <div className="bg-gradient-to-r from-blue-50 to-purple-50 rounded-lg p-6 border border-blue-200 print:hidden">
              <h3 className="text-xl font-bold text-gray-900 mb-3 text-center">
                {tPublicStoryPage('storyComplete.enjoyedTitle')}
              </h3>
              <p className="text-gray-700 text-center mb-6">
                {tPublicStoryPage('storyComplete.enjoyedDesc')}
              </p>

              <div className="flex flex-col sm:flex-row gap-4 justify-center">
                <a href={`/${locale}`} className="btn btn-primary flex items-center gap-2">
                  <Edit3 className="w-4 h-4" />
                  {tPublicStoryPage('actions.createOwnStory')}
                </a>

                <a
                  href={`/${locale}/stories/print/${story.storyId}`}
                  className="btn btn-secondary flex items-center gap-2"
                >
                  <Printer className="w-4 h-4" />
                  {tPublicStoryPage('actions.orderPrintedBook')}
                </a>

                {story.hasFreePdfDownloads ? (
                  <button
                    className="btn btn-outline flex items-center gap-2"
                    onClick={openFeaturedPdfModal}
                  >
                    <Download className="w-4 h-4" />
                    {tPublicStoryPage('actions.downloadPdf')}
                  </button>
                ) : (
                  <>
                    <Show when="signed-in">
                      <button
                        className="btn btn-outline flex items-center gap-2"
                        onClick={openSelfPrintModal}
                      >
                        <Download className="w-4 h-4" />
                        {tPublicStoryPage('actions.downloadPdf')}
                      </button>
                    </Show>
                    <Show when="signed-out">
                      <a
                        href={buildAuthEntryPath(locale, 'sign-in', `/${locale}/p/${slug}`)}
                        className="btn btn-outline flex items-center gap-2"
                      >
                        <Download className="w-4 h-4" />
                        {tPublicStoryPage('actions.signInToDownloadPdf')}
                      </a>
                    </Show>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Story Rating Section */}
        <div className="container mx-auto px-4 mt-8">
          <div className="max-w-4xl mx-auto">
            <PublicStoryRating
              storyId={story.storyId}
              onRatingSubmitted={(rating) => {
                console.log('Rating submitted:', rating);
              }}
            />
          </div>
        </div>

        <Show when="signed-in">
          <SelfPrintModal
            isOpen={showSelfPrintModal}
            storyId={story.storyId}
            storyTitle={story.title}
            onClose={() => setShowSelfPrintModal(false)}
          />
        </Show>
        <FeaturedStoryPdfDownloadModal
          isOpen={showFeaturedPdfModal}
          slug={slug}
          storyTitle={story.title}
          onClose={() => setShowFeaturedPdfModal(false)}
        />
      </div>

      {/* Custom CSS for responsive design */}
      <style jsx>{`
        @media (max-width: 480px) {
          .btn-sm {
            padding: 0.25rem 0.5rem;
            font-size: 0.75rem;
          }

          .badge {
            padding: 0.25rem 0.5rem;
            font-size: 0.75rem;
          }
        }
      `}</style>
    </div>
  );
}
