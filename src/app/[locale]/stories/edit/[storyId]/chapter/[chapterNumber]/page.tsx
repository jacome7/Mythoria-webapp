'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, RotateCcw, RotateCw } from 'lucide-react';
import { useUser } from '@clerk/nextjs';
import { useTranslations } from 'next-intl';
import { convertApiChaptersToChapters, type ApiChapter } from '@/utils/chapterConversion';

// Components
import ChapterEditor from '@/components/chapter-editor/ChapterEditor';
import ChapterNavigation from '../../../../../../../components/ChapterNavigation';
import ToastContainer from '../../../../../../../components/ToastContainer';
import AITextStoryEditor from '../../../../../../../components/AITextStoryEditor';
import AIImageEditor from '../../../../../../../components/AIImageEditor';

// Hooks
import { useToast } from '../../../../../../../hooks/useToast';

// API types (matching the route response)
interface ApiStory {
  storyId: string;
  title: string;
  synopsis?: string;
  dedicationMessage?: string;
  customAuthor?: string;
  coverUri?: string;
  backcoverUri?: string;
  targetAudience?: string;
  graphicalStyle?: string;
  createdAt: string;
  updatedAt: string;
}

interface ApiResponse {
  success: boolean;
  story: ApiStory;
  chapters: ApiChapter[];
}

interface ChapterResponse {
  chapter: ApiChapter;
}

export default function EditChapterPage() {
  const params = useParams<{
    storyId?: string;
    chapterNumber?: string;
    locale?: string;
  }>();
  const router = useRouter();
  const { user } = useUser();
  const userId = user?.id;
  const tLoading = useTranslations('Loading');
  const tErrors = useTranslations('Errors');
  const tActions = useTranslations('Actions');
  const tChapterEditor = useTranslations('ChapterEditor');
  const tStoryInfoEditor = useTranslations('StoryInfoEditor');
  const tEditor = useTranslations('Editor');

  const storyId = (params?.storyId as string | undefined) ?? '';
  const chapterNumber = parseInt((params?.chapterNumber as string | undefined) ?? '0', 10);
  const locale = (params?.locale as string | undefined) ?? '';

  // State
  const [storyData, setStoryData] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadingVersion, setLoadingVersion] = useState(false);
  const [historicalVersion, setHistoricalVersion] = useState<{
    storyId: string;
    chapter: ApiChapter;
  } | null>(null);
  const [showAITextEditor, setShowAITextEditor] = useState(false);
  const [showAIImageEditor, setShowAIImageEditor] = useState(false);
  const [selectedImageData, setSelectedImageData] = useState<{
    imageUri: string;
    imageType: 'cover' | 'backcover' | 'chapter';
    chapterNumber?: number;
    title?: string;
  } | null>(null);

  // Toast notifications
  const { toasts, addToast, removeToast } = useToast();

  // Calculate current chapter data
  const currentChapterData = storyData?.chapters.find((c) => c.chapterNumber === chapterNumber);
  const historicalChapter =
    historicalVersion?.storyId === storyId &&
    historicalVersion.chapter.chapterNumber === chapterNumber
      ? historicalVersion.chapter
      : null;
  const isVersionNavigationBusy =
    loading || saving || loadingVersion || showAITextEditor || showAIImageEditor;
  const chapterEditUrl = `/api/stories/${storyId}/chapters/${chapterNumber}/edit`;

  // Load story data
  const loadStoryData = useCallback(async () => {
    if (!storyId || !userId) return;

    try {
      setLoading(true);
      const response = await fetch(`/api/stories/${storyId}/edit`, { cache: 'no-store' });
      if (response.status === 422) {
        router.replace(`/${locale}/stories/read/${storyId}`);
        return;
      }

      if (!response.ok) {
        throw new Error('Failed to load story data');
      }

      const data: ApiResponse = await response.json();
      if (data.success) {
        setStoryData(data);

        // Verify the requested chapter exists
        if (!data.chapters.some((c) => c.chapterNumber === chapterNumber)) {
          throw new Error(tEditor('chapterNotFound'));
        }
      } else {
        throw new Error('Failed to load story');
      }
    } catch (error) {
      console.error('Error loading story:', error);
      addToast(tChapterEditor('errors.failedToLoadStoryData'), 'error');
    } finally {
      setLoading(false);
    }
  }, [storyId, userId, addToast, chapterNumber, tChapterEditor, tEditor, locale, router]);

  // Save chapter content and create new version
  const saveChapterContent = async (content: string, title: string) => {
    if (!currentChapterData || historicalChapter || isVersionNavigationBusy) return;

    try {
      setSaving(true);

      const response = await fetch(chapterEditUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: title || `Chapter ${chapterNumber}`,
          htmlContent: content,
          imageUri: currentChapterData.imageUri || null,
          imageThumbnailUri: currentChapterData.imageThumbnailUri || null,
          audioUri: currentChapterData.audioUri || null,
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to save chapter');
      }

      const { chapter: savedChapter }: ChapterResponse = await response.json();

      // Update local state with new version
      setStoryData((prev) => {
        if (!prev || prev.story.storyId !== storyId) return prev;

        const updatedChapters = prev.chapters.map((chapter) =>
          chapter.chapterNumber === chapterNumber ? savedChapter : chapter,
        );

        return { ...prev, chapters: updatedChapters };
      });

      addToast(
        tStoryInfoEditor('messages.chapterSavedWithVersion', {
          version: savedChapter.version,
        }),
        'success',
      );
    } catch (error) {
      console.error('Error saving chapter:', error);
      addToast(tStoryInfoEditor('messages.failedToSaveChapter'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const navigateChapterVersions = async (direction: 'previous' | 'next') => {
    if (!currentChapterData || isVersionNavigationBusy) return;
    const displayedChapter = historicalChapter ?? currentChapterData;

    setLoadingVersion(true);
    try {
      const response = await fetch(chapterEditUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ version: displayedChapter.version, direction }),
      });

      if (!response.ok) {
        throw new Error('Failed to load chapter version');
      }

      const { chapter }: ChapterResponse = await response.json();
      setHistoricalVersion(
        chapter.version < currentChapterData.version ? { storyId, chapter } : null,
      );
    } catch (error) {
      console.error('Error loading chapter version:', error);
      addToast(tEditor('failedToLoadChapterVersion'), 'error');
    } finally {
      setLoadingVersion(false);
    }
  };

  // Handle go back navigation
  const handleGoBack = () => {
    // Navigate to the specific chapter reading page
    router.push(`/${locale}/stories/read/${storyId}/chapter/${chapterNumber}`);
  };

  // Handle chapter navigation
  const handleChapterChange = (newChapterNumber: number) => {
    if (newChapterNumber === 0) {
      // Navigate to story info edit page
      router.push(`/${locale}/stories/edit/${storyId}`);
    } else {
      // Navigate to different chapter edit page
      router.push(`/${locale}/stories/edit/${storyId}/chapter/${newChapterNumber}`);
    }
  };

  // Handle AI edit success
  const handleAIEditSuccess = async (updatedData: Record<string, unknown>) => {
    // Handle full story edit - redirect to main story page
    if (updatedData.scope === 'story') {
      const storyEditData = updatedData as {
        scope: 'story';
        updatedChapters: Array<{
          chapterNumber: number;
          success: boolean;
          error?: string;
        }>;
        totalChapters: number;
        successfulEdits: number;
        failedEdits: number;
        autoSaved: boolean;
      };

      // Show toast with results
      const successCount = storyEditData.successfulEdits;
      const failCount = storyEditData.failedEdits;

      if (failCount > 0) {
        const failedChapters = storyEditData.updatedChapters
          .filter((ch) => !ch.success)
          .map((ch) => ch.chapterNumber)
          .join(', ');

        addToast(
          tEditor('chapterUpdates.chaptersUpdatedSuccessfully', {
            successCount,
            failedChapters,
          }),
          'warning',
        );
      } else {
        addToast(tEditor('chapterUpdates.allChaptersUpdated', { successCount }), 'success');
      }

      // Redirect to main story edit page
      router.push(`/${locale}/stories/edit/${storyId}`);
      return;
    }

    await loadStoryData();
    addToast(
      typeof updatedData.updatedHtml === 'string'
        ? tStoryInfoEditor('messages.chapterUpdatedSuccessfully')
        : tStoryInfoEditor('messages.contentUpdatedSuccessfully'),
      'success',
    );
  };

  // Handle AI edit optimistic update
  const handleAIEditOptimisticUpdate = (_updatedData: Record<string, unknown>) => {
    // Mark as intentionally unused for now to avoid lint warnings until optimistic UI is implemented
    void _updatedData;
  };

  // Handle AI edit revert
  const handleAIEditRevertUpdate = (_originalData: Record<string, unknown>) => {
    // Mark as intentionally unused for now to avoid lint warnings until revert logic is implemented
    void _originalData;
  };

  // Handle image edit
  const handleImageEdit = (imageData: {
    imageUri: string;
    imageType: string;
    chapterNumber?: number;
  }) => {
    setSelectedImageData({
      imageUri: imageData.imageUri,
      imageType: imageData.imageType as 'cover' | 'backcover' | 'chapter',
      chapterNumber: imageData.chapterNumber,
      title: tEditor('imageEditor.chapterTitle', {
        chapterNumber: imageData.chapterNumber ?? 0,
      }),
    });
    setShowAIImageEditor(true);
  };

  // Load data on mount
  useEffect(() => {
    loadStoryData();
  }, [loadStoryData]);

  // Full-page spinner only for the initial load; background refreshes must not unmount open
  // modals (e.g. AIImageEditor while an image job is running).
  if (loading && !storyData) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div className="text-center">
          <div className="loading loading-spinner loading-lg text-primary mb-4"></div>
          <p className="text-lg font-medium">{tLoading('default')}</p>
        </div>
      </div>
    );
  }

  // Error state
  if (!storyData || !currentChapterData) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div className="text-center max-w-md">
          <div className="text-6xl mb-4">😞</div>
          <h1 className="text-2xl font-bold mb-2">{tErrors('generic')}</h1>
          <p className="text-base-content/70 mb-6">{tEditor('chapterNotFound')}</p>
          <button
            onClick={() => router.push(`/${locale}/stories/edit/${storyId}`)}
            className="btn btn-primary"
          >
            <ArrowLeft className="w-4 h-4 mr-2" />
            {tEditor('backToStory')}
          </button>
        </div>
      </div>
    );
  }

  const canViewPrevious = historicalChapter?.hasPreviousVersion ?? currentChapterData.version > 1;

  return (
    <div className="min-h-screen bg-base-100">
      {/* Header */}
      <div className="relative z-40 overflow-visible bg-base-200 border-b border-base-300 px-3 py-2.5 sm:px-4 sm:py-3">
        <div className="mx-auto grid max-w-7xl grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:gap-3">
          <button
            aria-label={tActions('goBack')}
            onClick={handleGoBack}
            className="btn btn-ghost btn-sm justify-self-start"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline ml-2">{tActions('goBack')}</span>
          </button>

          <h1
            className="min-w-0 truncate px-1 text-center text-base font-bold leading-tight sm:px-3 sm:text-xl"
            title={storyData.story.title}
          >
            {storyData.story.title}
          </h1>

          <div className="flex min-w-0 items-center justify-end gap-1.5 sm:gap-2">
            {/* Navigation */}
            <ChapterNavigation
              chapters={convertApiChaptersToChapters(storyData.chapters)}
              currentChapter={chapterNumber}
              onChapterChange={handleChapterChange}
            />

            {/* Version Control */}
            <button
              onClick={() => navigateChapterVersions('previous')}
              disabled={!canViewPrevious || isVersionNavigationBusy}
              className="btn btn-outline btn-sm"
              aria-label={tEditor('undoPreviousVersion')}
              title={tEditor('undoPreviousVersion')}
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              onClick={() => navigateChapterVersions('next')}
              disabled={!historicalChapter || isVersionNavigationBusy}
              className="btn btn-outline btn-sm"
              aria-label={tEditor('redoNextVersion')}
              title={tEditor('redoNextVersion')}
            >
              <RotateCw className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="md:max-w-7xl md:mx-auto md:p-4">
        <div className="space-y-6 md:space-y-6">
          {historicalChapter && (
            <>
              <div className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-base-200 p-3 md:mx-0 md:mt-0">
                <p role="status" className="text-sm font-medium">
                  {tEditor('viewingPreviousVersion', { version: historicalChapter.version })}
                </p>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  disabled={isVersionNavigationBusy}
                  onClick={() => setHistoricalVersion(null)}
                >
                  {tEditor('backToLatestVersion')}
                </button>
              </div>
              <ChapterEditor
                key={historicalChapter.id}
                initialContent={historicalChapter.htmlContent}
                chapterTitle={historicalChapter.title}
                chapterImageUri={historicalChapter.imageUri}
                chapterNumber={chapterNumber}
                readOnly
              />
            </>
          )}
          {/* Chapter Editor */}
          <div hidden={Boolean(historicalChapter)}>
            <ChapterEditor
              key={currentChapterData.id}
              initialContent={currentChapterData.htmlContent}
              chapterTitle={currentChapterData.title}
              chapterImageUri={currentChapterData.imageUri}
              chapterNumber={chapterNumber}
              storyId={storyId}
              locale={locale}
              onSave={loadingVersion || loading ? undefined : saveChapterContent}
              onAIEdit={() => {
                if (!isVersionNavigationBusy) setShowAITextEditor(true);
              }}
              onImageEdit={(imageData) => {
                if (!isVersionNavigationBusy) handleImageEdit(imageData);
              }}
              isLoading={saving}
            />
          </div>
        </div>

        {/* AI Text Editor Modal */}
        <AITextStoryEditor
          isOpen={showAITextEditor}
          onClose={() => setShowAITextEditor(false)}
          story={{
            storyId: storyData.story.storyId,
            title: storyData.story.title,
            coverUri: storyData.story.coverUri,
            backcoverUri: storyData.story.backcoverUri,
            targetAudience: storyData.story.targetAudience,
            graphicalStyle: storyData.story.graphicalStyle,
          }}
          chapters={storyData.chapters.map((chapter) => ({
            id: chapter.id,
            chapterNumber: chapter.chapterNumber,
            title: chapter.title,
            imageUri: chapter.imageUri,
            imageThumbnailUri: chapter.imageThumbnailUri,
            htmlContent: chapter.htmlContent,
            audioUri: chapter.audioUri,
            version: chapter.version,
          }))}
          currentChapter={{
            id: currentChapterData.id,
            chapterNumber: currentChapterData.chapterNumber,
            title: currentChapterData.title,
            imageUri: currentChapterData.imageUri,
            imageThumbnailUri: currentChapterData.imageThumbnailUri,
            htmlContent: currentChapterData.htmlContent,
            audioUri: currentChapterData.audioUri,
            version: currentChapterData.version,
          }}
          onEditSuccess={handleAIEditSuccess}
          onOptimisticUpdate={handleAIEditOptimisticUpdate}
          onRevertUpdate={handleAIEditRevertUpdate}
        />

        {/* AI Image Editor Modal */}
        {selectedImageData && (
          <AIImageEditor
            isOpen={showAIImageEditor}
            onClose={() => {
              setShowAIImageEditor(false);
              setSelectedImageData(null);
            }}
            story={{
              storyId: storyData.story.storyId,
              title: storyData.story.title,
              coverUri: storyData.story.coverUri,
              backcoverUri: storyData.story.backcoverUri,
              targetAudience: storyData.story.targetAudience,
              graphicalStyle: storyData.story.graphicalStyle,
            }}
            imageData={selectedImageData}
            onImageEditSuccess={handleAIEditSuccess}
            onOptimisticUpdate={handleAIEditOptimisticUpdate}
            onRevertUpdate={handleAIEditRevertUpdate}
          />
        )}
      </div>

      {/* Toast Container */}
      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </div>
  );
}
