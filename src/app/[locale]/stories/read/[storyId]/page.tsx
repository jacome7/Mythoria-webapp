'use client';

import StoryGiftOffer from '@/components/StoryGiftOffer';
import QualifiedShareOpen from '@/components/QualifiedShareOpen';
import { premiumCopyIntent } from '@/lib/premium-children-book/copy-intent';
import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, BookOpen, Copy, Edit3, Share2, Volume2 } from 'lucide-react';
import PrivateStoryReaderGate from '@/components/PrivateStoryReaderGate';
import { useRouter } from 'next/navigation';
import { useParams } from 'next/navigation';
import StoryReader from '../../../../../components/StoryReader';
import StoryPrintActions from '../../../../../components/StoryPrintActions';
import ShareModal from '../../../../../components/ShareModal';
import { useToast } from '@/hooks/useToast';
import ToastContainer from '../../../../../components/ToastContainer';
import { SelfPrintModal } from '../../../../../components/self-print/SelfPrintModal';
import type { PremiumBookReaderData } from '@/lib/premium-children-book/reader';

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
  chapterCount?: number;
  backcoverUri?: string;
  status?: 'draft' | 'writing' | 'published';
  isPublic?: boolean;
  slug?: string;
}

export default function ReadStoryPage() {
  const { storyId = '' } = useParams<{ storyId?: string }>();
  return (
    <PrivateStoryReaderGate resourceKey={storyId}>
      <StoryCover storyId={storyId} />
    </PrivateStoryReaderGate>
  );
}

function StoryCover({ storyId }: { storyId: string }) {
  const router = useRouter();
  const locale = useLocale();
  const tLoading = useTranslations('Loading');
  const tErrors = useTranslations('Errors');
  const tActions = useTranslations('Actions');
  const tMyStories = useTranslations('MyStoriesPage');
  const [story, setStory] = useState<Story | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [premiumBook, setPremiumBook] = useState<PremiumBookReaderData | undefined>(undefined);
  const [editingPremiumBook, setEditingPremiumBook] = useState(false);
  const [canSharePremiumBook, setCanSharePremiumBook] = useState(false);
  const [canPrintPremiumBook, setCanPrintPremiumBook] = useState(false);
  const [canSelfPrintPremiumBook, setCanSelfPrintPremiumBook] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showSelfPrintModal, setShowSelfPrintModal] = useState(false);
  const { toasts, successWithAction, error: toastError, removeToast } = useToast();

  useEffect(() => {
    if (!storyId) return;
    const controller = new AbortController();
    const { signal } = controller;
    const fetchStory = async () => {
      try {
        const response = await fetch(`/api/stories/${storyId}/chapters`, {
          cache: 'no-store',
          signal,
        });
        if (signal.aborted) return;
        if (response.ok) {
          const data = await response.json();
          if (signal.aborted) return;
          setStory(data.story);
          setChapters(data.chapters);
          setPremiumBook(data.premiumBook);
          setCanSharePremiumBook(Boolean(data.canShare));
          setCanPrintPremiumBook(Boolean(data.canPrint));
          setCanSelfPrintPremiumBook(Boolean(data.canSelfPrint));
          if (data.canSelfPrint && window.location.hash === '#self-print')
            setShowSelfPrintModal(true);
          if (data.canShare && window.location.hash === '#share') setShowShareModal(true);
          if (
            data.canShare &&
            data.premiumBook?.revision &&
            window.location.hash === '#illustration-editor'
          ) {
            setEditingPremiumBook(true);
          }
        } else if (response.status === 401) {
          setLoadError(tErrors('storySignInRequired'));
        } else if (response.status === 403) {
          setLoadError(tErrors('storyWrongAccount'));
        } else if (response.status === 404) {
          setLoadError(tErrors('storyNotFoundGeneric'));
        } else {
          setLoadError(tErrors('failedToLoad'));
        }
      } catch (error) {
        if (signal.aborted) return;
        console.error('Error fetching story:', error);
        setLoadError(tErrors('failedToLoad'));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    void fetchStory();
    return () => controller.abort();
  }, [storyId, tErrors]);

  const refreshPremiumBook = async () => {
    const response = await fetch(`/api/stories/${storyId}/chapters`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Could not refresh the premium edition');
    const data: { premiumBook?: PremiumBookReaderData } = await response.json();
    if (!data.premiumBook?.revision) throw new Error('Premium edition unavailable');
    setPremiumBook(data.premiumBook);
  };

  const leavePremiumEditMode = () => {
    setEditingPremiumBook(false);
    if (window.location.hash === '#illustration-editor') {
      const { pathname, search } = window.location;
      window.history.replaceState(null, '', pathname + search);
    }
  };

  const navigateToListen = () => {
    router.push(`/${locale}/stories/listen/${storyId}`);
  };

  const navigateToEdit = () => {
    router.push(`/${locale}/stories/edit/${storyId}`);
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

  const handleDuplicate = async () => {
    try {
      const intent = premiumBook ? premiumCopyIntent(storyId) : undefined;
      const resp = await fetch(`/api/my-stories/${storyId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Do not send locale when duplicating; language remains original.
        body: JSON.stringify({ action: 'duplicate', intentId: intent?.intentId }),
      });
      if (!resp.ok) throw new Error(`Duplicate failed: ${resp.status}`);
      const data = await resp.json();
      intent?.complete();
      const newId = data?.story?.storyId || data?.storyId;
      const link = `/${locale}/stories/read/${newId}`;
      // localized message comes from MyStoriesPage duplicate.success for consistency
      successWithAction(tMyStories('duplicate.success'), tActions('open'), link);
    } catch (e) {
      console.error(e);
      toastError(tActions('tryAgain'));
    }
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

  if (loadError) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div className="text-center">
          <div className="text-6xl mb-4">📚</div>
          <h1 className="text-3xl font-bold mb-4">{tErrors('oops')}</h1>
          <p className="text-lg mb-6">{loadError}</p>
          <button onClick={() => router.back()} className="btn btn-primary">
            {tActions('goBack')}
          </button>
        </div>
      </div>
    );
  }

  if (!story || (!premiumBook && chapters.length === 0)) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-3xl font-bold mb-4">{tErrors('noChaptersFound')}</h1>
          <p className="text-lg mb-6">{tErrors('noChaptersFoundDesc')}</p>
          <button onClick={() => router.push(`/${locale}/my-stories`)} className="btn btn-primary">
            {tActions('backToMyStories')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-base-100">
      <QualifiedShareOpen storyId={storyId} />
      {/* Action Bar */}
      <div className="relative z-[80] overflow-visible bg-base-200 border-b border-base-300 px-1 py-3 sm:px-4 print:hidden">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-1 sm:gap-2 max-sm:[&_.btn-sm]:px-2">
          <button
            aria-label={tActions('backToMyStories')}
            onClick={navigateToMyStories}
            className="btn btn-ghost btn-sm shrink-0"
          >
            <ArrowLeft className="w-4 h-4 sm:mr-2" />
            <span className="hidden sm:inline">{tActions('backToMyStories')}</span>
          </button>

          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1 sm:gap-2">
            <button
              type="button"
              onClick={premiumBook ? leavePremiumEditMode : undefined}
              aria-label={tActions('read')}
              aria-pressed={premiumBook ? !editingPremiumBook : undefined}
              className={`btn btn-ghost btn-sm ${editingPremiumBook ? '' : 'btn-active'}`}
            >
              <BookOpen aria-hidden="true" className="w-4 h-4" />
              <span className="hidden sm:inline sm:ml-2">{tActions('read')}</span>
            </button>

            <button
              aria-label={tActions('listen')}
              onClick={navigateToListen}
              className="btn btn-ghost btn-sm"
            >
              <Volume2 className="w-4 h-4" />
              <span className="hidden sm:inline sm:ml-2">{tActions('listen')}</span>
            </button>
            {(!premiumBook || (canSharePremiumBook && premiumBook.revision)) && (
              <button
                type="button"
                onClick={
                  premiumBook
                    ? editingPremiumBook
                      ? leavePremiumEditMode
                      : () => setEditingPremiumBook(true)
                    : navigateToEdit
                }
                aria-label={tActions('edit')}
                aria-pressed={premiumBook ? editingPremiumBook : undefined}
                className={`btn btn-ghost btn-sm ${editingPremiumBook ? 'btn-active' : ''}`}
              >
                <Edit3 aria-hidden="true" className="w-4 h-4" />
                <span className="hidden sm:inline sm:ml-2">{tActions('edit')}</span>
              </button>
            )}
            {!premiumBook && (
              <StoryPrintActions onPrint={handlePrint} onDownload={handleDownload} />
            )}
            {premiumBook && (canPrintPremiumBook || canSelfPrintPremiumBook) && (
              <StoryPrintActions
                onPrint={canPrintPremiumBook ? handlePrint : undefined}
                onDownload={canSelfPrintPremiumBook ? handleDownload : undefined}
              />
            )}

            {(!premiumBook || canSharePremiumBook) && (
              <button
                onClick={handleShare}
                aria-label={tActions('share')}
                className="btn btn-ghost btn-sm"
              >
                <Share2 className="w-4 h-4" />
                <span className="hidden sm:inline sm:ml-2">{tActions('share')}</span>
              </button>
            )}

            {(!premiumBook || canSharePremiumBook) && (
              <button
                aria-label={tActions('duplicate')}
                onClick={handleDuplicate}
                className="btn btn-ghost btn-sm"
              >
                <Copy className="w-4 h-4" />
                <span className="hidden sm:inline sm:ml-2">{tActions('duplicate')}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {!editingPremiumBook &&
        (premiumBook ? canPrintPremiumBook : story.status === 'published') && (
          <StoryGiftOffer
            chapterCount={story.chapterCount ?? chapters.length}
            cover={story.coverUri}
            chapters={chapters}
            premiumBook={premiumBook}
            onPrint={handlePrint}
          />
        )}

      {/* Story Reader - First page with cover and table of contents */}
      <StoryReader
        storyId={storyId}
        story={story}
        chapters={chapters}
        editablePremium={canSharePremiumBook}
        editingPremium={editingPremiumBook}
        onPremiumEditionChanged={refreshPremiumBook}
        premiumBook={premiumBook}
        premiumShareStoryId={storyId}
        currentChapter={0} // 0 = first page
      />

      {/* Share Modal */}
      <ShareModal
        storyId={storyId}
        storyTitle={story.title}
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        isPublic={story.isPublic}
        slug={story.slug}
        viewOnly={Boolean(premiumBook)}
      />

      <SelfPrintModal
        isOpen={showSelfPrintModal}
        storyId={storyId}
        storyTitle={story?.title}
        onClose={() => setShowSelfPrintModal(false)}
      />

      {/* Toasts */}
      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </div>
  );
}
