'use client';

import QualifiedShareOpen from '@/components/QualifiedShareOpen';
import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Edit3, Share2, Volume2 } from 'lucide-react';
import PrivateStoryReaderGate from '@/components/PrivateStoryReaderGate';
import { useRouter } from 'next/navigation';
import { useParams } from 'next/navigation';
import StoryReader from '../../../../../../../components/StoryReader';
import StoryRating from '../../../../../../../components/StoryRating';
import StoryPrintActions from '../../../../../../../components/StoryPrintActions';
import ShareModal from '../../../../../../../components/ShareModal';
import { SelfPrintModal } from '../../../../../../../components/self-print/SelfPrintModal';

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

interface Story {
  title: string;
  authorName: string;
  dedicationMessage?: string;
  targetAudience?: string;
  graphicalStyle?: string;
  coverUri?: string;
  backcoverUri?: string;
}

export default function ReadChapterPage() {
  const { storyId = '', chapterNumber: chapter = '' } = useParams<{
    storyId?: string;
    chapterNumber?: string;
  }>();
  const chapterNumber = /^[1-9]\d*$/.test(chapter) ? Number(chapter) : 0;
  return (
    <PrivateStoryReaderGate resourceKey={`${storyId}/chapter/${chapter}`}>
      <StoryChapter storyId={storyId} chapterNumber={chapterNumber} />
    </PrivateStoryReaderGate>
  );
}

function StoryChapter({ storyId, chapterNumber }: { storyId: string; chapterNumber: number }) {
  const router = useRouter();
  const locale = useLocale();
  const tLoading = useTranslations('Loading');
  const tErrors = useTranslations('Errors');
  const tActions = useTranslations('Actions');
  const [story, setStory] = useState<Story | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [currentChapter, setCurrentChapter] = useState<Chapter | null>(null);
  const [loading, setLoading] = useState(Boolean(storyId && chapterNumber));
  const [error, setError] = useState<string | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showSelfPrintModal, setShowSelfPrintModal] = useState(false);

  useEffect(() => {
    if (!storyId || !chapterNumber) return;
    const controller = new AbortController();
    const { signal } = controller;
    const fetchChapter = async () => {
      try {
        const response = await fetch(`/api/stories/${storyId}/chapters/${chapterNumber}`, {
          signal,
        });
        if (signal.aborted) return;
        if (response.ok) {
          const data = await response.json();
          if (signal.aborted) return;
          if (data.redirectToReader) {
            router.replace(`/${locale}/stories/read/${storyId}`);
            return;
          }
          setStory(data.story);
          setChapters(data.chapters);
          setCurrentChapter(data.currentChapter);
        } else if (response.status === 401) {
          setError(tErrors('storySignInRequired'));
        } else if (response.status === 403) {
          setError(tErrors('storyWrongAccount'));
        } else if (response.status === 404) {
          setError(tErrors('storyNotFoundGeneric'));
        } else {
          setError(tErrors('failedToLoad'));
        }
      } catch (error) {
        if (signal.aborted) return;
        console.error('Error fetching story chapter:', error);
        setError(tErrors('failedToLoad'));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    void fetchChapter();
    return () => controller.abort();
  }, [storyId, chapterNumber, tErrors, locale, router]);

  const navigateToListen = () => {
    router.push(`/${locale}/stories/listen/${storyId}`);
  };

  const navigateToEdit = () => {
    router.push(`/${locale}/stories/edit/${storyId}/chapter/${chapterNumber}`);
  };

  const navigateToMyStories = () => {
    router.push(`/${locale}/my-stories`);
  };

  const handlePrint = () => {
    router.push(`/${locale}/stories/print/${storyId}`);
  };

  const handleShare = () => {
    setShowShareModal(true);
  };

  const handleDownload = () => {
    setShowSelfPrintModal(true);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div className="text-center">
          <div className="loading loading-spinner loading-lg mb-4"></div>
          <p className="text-lg">{tLoading('default')}</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div className="text-center">
          <div className="text-6xl mb-4">📚</div>
          <h1 className="text-3xl font-bold mb-4">{tErrors('oops')}</h1>
          <p className="text-lg mb-6">{error}</p>
          <button onClick={() => router.back()} className="btn btn-primary">
            {tActions('goBack')}
          </button>
        </div>
      </div>
    );
  }

  if (!story || !currentChapter) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div className="text-center">
          <div className="text-6xl mb-4">📚</div>
          <h1 className="text-3xl font-bold mb-4">{tErrors('chapterNotFound')}</h1>
          <p className="text-lg mb-6">{tErrors('chapterNotFoundDesc')}</p>
          <button
            onClick={() => router.push(`/${locale}/stories/read/${storyId}`)}
            className="btn btn-primary"
          >
            {tActions('backToStory')}
          </button>
        </div>
      </div>
    );
  }

  const lastChapterNumber = Math.max(...chapters.map((chapter) => chapter.chapterNumber));
  const isLastChapter = currentChapter.chapterNumber === lastChapterNumber;

  return (
    <div className="min-h-screen bg-base-100">
      {/* Action Bar */}
      <div className="relative z-[80] overflow-visible bg-base-200 border-b border-base-300 px-1 py-3 sm:px-4 print:hidden">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-1 sm:gap-2 max-sm:[&_.btn-sm]:px-2">
          <button
            aria-label={tActions('backToMyStories')}
            onClick={navigateToMyStories}
            className="btn btn-ghost btn-sm"
          >
            <ArrowLeft className="w-4 h-4 sm:mr-2" />
            <span className="hidden sm:inline">{tActions('backToMyStories')}</span>
          </button>

          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1 sm:gap-2">
            <button
              aria-label={tActions('listen')}
              onClick={navigateToListen}
              className="btn btn-ghost btn-sm"
            >
              <Volume2 className="w-4 h-4" />
              <span className="hidden sm:inline sm:ml-2">{tActions('listen')}</span>
            </button>

            <button
              aria-label={tActions('edit')}
              onClick={navigateToEdit}
              className="btn btn-ghost btn-sm"
            >
              <Edit3 className="w-4 h-4" />
              <span className="hidden sm:inline sm:ml-2">{tActions('edit')}</span>
            </button>

            <StoryPrintActions onPrint={handlePrint} onDownload={handleDownload} />

            <button
              aria-label={tActions('share')}
              onClick={handleShare}
              className="btn btn-ghost btn-sm"
            >
              <Share2 className="w-4 h-4" />
              <span className="hidden sm:inline sm:ml-2">{tActions('share')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Story Reader */}
      <QualifiedShareOpen storyId={storyId} reader={{ chapter: chapterNumber }} />
      <StoryReader
        storyId={storyId}
        story={story}
        chapters={chapters}
        currentChapter={chapterNumber}
      />

      {isLastChapter && (
        <div className="max-w-4xl mx-auto p-4 print:hidden">
          <StoryRating storyId={storyId} />
        </div>
      )}

      {/* Share Modal */}
      <ShareModal
        storyId={storyId}
        storyTitle={story.title}
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
      />

      <SelfPrintModal
        isOpen={showSelfPrintModal}
        storyId={storyId}
        storyTitle={story?.title}
        onClose={() => setShowSelfPrintModal(false)}
      />
    </div>
  );
}
