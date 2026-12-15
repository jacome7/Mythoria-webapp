'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AlertCircle, Download, Edit3, Loader2, Printer } from 'lucide-react';
import { Show } from '@clerk/nextjs';
import { useParams } from 'next/navigation';
import StoryReader from '@/components/StoryReader';
import QualifiedShareOpen from '@/components/QualifiedShareOpen';
import { useExperimentArm } from '@/lib/product-experiments/client';
import ReaderExperiment from '@/components/product-experiments/ReaderExperiment';
import PublicStoryRating from '@/components/PublicStoryRating';
import { SelfPrintModal } from '@/components/self-print/SelfPrintModal';
import { buildAuthEntryPath } from '@/lib/auth-return';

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

interface PublicChapterData {
  success: boolean;
  story: {
    storyId: string;
    title: string;
    synopsis?: string;
    targetAudience?: string;
    graphicalStyle?: string;
    createdAt: string;
    isPublic: boolean;
    slug: string;
    authorName: string;
    dedicationMessage?: string;
    coverUri?: string;
    backcoverUri?: string;
  };
  chapters: Chapter[];
  currentChapter: Chapter;
  accessLevel: 'public';
  error?: string;
}

export default function PublicChapterPage() {
  const params = useParams();
  const locale = useLocale();
  const tPublicStoryPage = useTranslations('PublicStoryPage');
  const tPublicStoryChapter = useTranslations('PublicStoryChapter');
  const tStoryReader = useTranslations('StoryReader');
  const tActions = useTranslations('Actions');
  const slug = Array.isArray(params?.slug)
    ? (params?.slug[0] ?? '')
    : ((params?.slug as string | undefined) ?? '');
  const chapterParam = Array.isArray(params?.chapterNumber)
    ? (params?.chapterNumber[0] ?? '')
    : ((params?.chapterNumber as string | undefined) ?? '');
  const chapterNumber = parseInt(chapterParam || '0', 10);

  const chapterKey = `${locale}/${slug}/${chapterNumber}`;
  const hasChapter = !!slug && chapterNumber > 0;
  const [result, setResult] = useState<{
    key: string;
    data?: PublicChapterData;
    error?: string;
  }>();
  const [showSelfPrintModal, setShowSelfPrintModal] = useState(false);
  const { data, error } = (result?.key === chapterKey ? result : undefined) ?? {};
  const loading = hasChapter && result?.key !== chapterKey;

  useEffect(() => {
    if (!hasChapter) return;
    const request = new AbortController();
    const fetchPublicChapter = async () => {
      try {
        const response = await fetch(`/api/p/${slug}/chapter/${chapterNumber}`, {
          signal: request.signal,
        });
        const chapter = await response.json();
        if (request.signal.aborted) return;
        if (chapter.redirectToReader) {
          window.location.replace(`/${locale}/p/${slug}`);
          return;
        }

        if (response.ok && chapter.success) {
          setResult({ key: chapterKey, data: chapter });
        } else {
          setResult({
            key: chapterKey,
            error: tPublicStoryChapter('errors.failedToLoadChapter'),
          });
        }
      } catch (err) {
        if (!request.signal.aborted) {
          console.error('Error fetching public chapter:', err);
          setResult({ key: chapterKey, error: tPublicStoryChapter('errors.failedToLoadChapter') });
        }
      }
    };

    void fetchPublicChapter();
    return () => request.abort();
  }, [chapterKey, hasChapter, slug, chapterNumber, tPublicStoryChapter, locale]);

  // Set page title when data is loaded
  useEffect(() => {
    if (data?.story && data?.currentChapter) {
      const story = data.story;
      const chapter = data.currentChapter;
      document.title = tPublicStoryChapter('metadata.chapterPageTitle', {
        title: story.title,
        number: chapter.chapterNumber,
      });
    }
  }, [data, tPublicStoryChapter]);

  const readerArm = useExperimentArm('reader_cta', !!data && !error && !loading);

  if (loading) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div role="status" className="flex flex-col items-center space-y-4">
          <Loader2 aria-hidden="true" className="animate-spin w-8 h-8 text-primary" />
          <p className="text-lg">{tStoryReader('loadingChapter')}</p>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div className="text-center space-y-4">
          <AlertCircle className="w-16 h-16 text-error mx-auto" />
          <h1 className="text-2xl font-bold">{tPublicStoryChapter('chapterNotFound')}</h1>
          <p className="text-base-content/70">
            {error || tPublicStoryChapter('chapterNotAvailable')}
          </p>
          <button onClick={() => window.history.back()} className="btn btn-primary">
            {tActions('goBack')}
          </button>
        </div>
      </div>
    );
  }

  const story = data.story;
  const chapters = data.chapters;
  const isLastChapter = chapterNumber === chapters.length;
  const openSelfPrintModal = () => setShowSelfPrintModal(true);

  return (
    <div className="min-h-screen bg-base-100">
      <QualifiedShareOpen publicSlug={slug} reader={{ chapter: chapterNumber }} />
      {/* Header */}
      <div className="bg-base-200 border-b border-base-300 p-4 print:hidden">
        <div className="max-w-6xl mx-auto">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-bold">{story.title}</h1>
              <p className="text-sm text-base-content/70">
                {tPublicStoryChapter('chapter')} {chapterNumber}: {data.currentChapter.title}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Story Reader */}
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
        }}
        chapters={chapters}
        currentChapter={chapterNumber}
        focusChapterHeading
      />

      <ReaderExperiment lastChapter={isLastChapter} arm={readerArm} />

      {/* Last Chapter CTAs */}
      {isLastChapter && (
        <div className="max-w-4xl mx-auto p-4 print:hidden">
          <div className="bg-gradient-to-r from-blue-50 to-purple-50 rounded-lg p-6 mt-8 border border-blue-200">
            <h3 className="text-xl font-bold text-gray-900 mb-3 text-center">
              {tPublicStoryChapter('lastChapter.enjoyedTitle')}
            </h3>
            <p className="text-gray-700 text-center mb-6">
              {tPublicStoryChapter('lastChapter.enjoyedDesc')}
            </p>

            <div className="flex flex-col sm:flex-row gap-4 justify-center">
              <a
                href={readerArm === 'treatment' ? `/${locale}/tell-your-story` : `/${locale}`}
                className="btn btn-primary flex items-center gap-2"
              >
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
                  href={buildAuthEntryPath(
                    locale,
                    'sign-in',
                    `/${locale}/p/${slug}/chapter/${chapterNumber}`,
                  )}
                  className="btn btn-outline flex items-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  {tPublicStoryPage('actions.signInToDownloadPdf')}
                </a>
              </Show>
            </div>
          </div>
        </div>
      )}

      {/* Story Rating */}
      <div className="max-w-4xl mx-auto p-4 print:hidden">
        <PublicStoryRating storyId={story.storyId} />
      </div>

      <Show when="signed-in">
        <SelfPrintModal
          isOpen={showSelfPrintModal}
          storyId={story.storyId}
          storyTitle={story.title}
          onClose={() => setShowSelfPrintModal(false)}
        />
      </Show>
    </div>
  );
}
