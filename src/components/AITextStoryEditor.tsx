'use client';

import { CheckoutActionLabel } from '@/components/direct-payments/CheckoutActionLabel';
import ModalPortal from '@/components/ModalPortal';
import { useState, useEffect } from 'react';
import { AlertCircle, Edit3, X, Zap } from 'lucide-react';
import { useTranslations } from 'next-intl';
import JobProgressModal from './JobProgressModal';
import { createTextEditJob } from '@/utils/async-job-api';
import { DirectEditPrice, useEditPurchase } from './direct-payments/DirectEditPrice';

interface Chapter {
  id: string;
  chapterNumber: number;
  title: string;
  imageUri: string | null;
  imageThumbnailUri: string | null;
  htmlContent: string;
  audioUri: string | null;
  version: number;
}

interface Story {
  storyId: string;
  title: string;
  coverUri?: string;
  backcoverUri?: string;
  targetAudience?: string;
  graphicalStyle?: string;
}

interface AITextStoryEditorProps {
  isOpen: boolean;
  onClose: () => void;
  story: Story;
  chapters: Chapter[];
  currentChapter?: Chapter; // If editing from chapter page
  onEditSuccess: (updatedData: Record<string, unknown>) => void;
  onOptimisticUpdate?: (updatedData: Record<string, unknown>) => void;
  onRevertUpdate?: (originalData: Record<string, unknown>) => void;
}

type EditScope = 'chapter' | 'story';

export default function AITextStoryEditor({
  isOpen,
  onClose,
  story,
  chapters,
  currentChapter,
  onEditSuccess,
  onOptimisticUpdate,
  onRevertUpdate,
}: AITextStoryEditorProps) {
  const tAITextStoryEditor = useTranslations('AITextStoryEditor');
  const tDirect = useTranslations('DirectPayments');
  const [editScope, setEditScope] = useState<EditScope>(currentChapter ? 'chapter' : 'story');
  const [selectedChapter, setSelectedChapter] = useState<number | null>(
    currentChapter ? currentChapter.chapterNumber : null,
  );
  const [userRequest, setUserRequest] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editPurchase = useEditPurchase(
    isOpen,
    'text_edits',
    editScope === 'story' ? chapters.length : 1,
  );

  // Job progress state
  const [showJobProgress, setShowJobProgress] = useState(false);
  const [currentJobId, setCurrentJobId] = useState<string | null>(null);

  // Reset state when modal opens/closes
  useEffect(() => {
    if (isOpen) {
      setUserRequest('');
      setError(null);
      setEditScope(currentChapter ? 'chapter' : 'story');
      setSelectedChapter(currentChapter ? currentChapter.chapterNumber : null);
    }
  }, [isOpen, currentChapter]);

  // Handle text edit
  const handleTextEdit = async () => {
    if (!userRequest.trim()) {
      setError(tAITextStoryEditor('errors.enterRequest'));
      return;
    }

    if (!editPurchase.ready) return;
    if (editPurchase.packs > 0) {
      await editPurchase.checkout.purchase({
        kind: 'text_edit',
        storyId: story.storyId,
        body: textEditParams(),
      });
      return;
    }
    await performTextEdit();
  };

  const textEditParams = () => ({
    storyId: story.storyId,
    userRequest: userRequest.trim(),
    scope: editScope,
    ...(editScope === 'chapter' && selectedChapter ? { chapterNumber: selectedChapter } : {}),
  });

  const performTextEdit = async () => {
    setIsLoading(true);
    setError(null);

    try {
      // Create async job
      const jobResponse = await createTextEditJob(textEditParams());
      console.log('🚀 Text edit job created:', jobResponse);

      if (jobResponse.success && jobResponse.jobId) {
        // Show progress modal and start tracking
        setCurrentJobId(jobResponse.jobId);
        setShowJobProgress(true);
        setIsLoading(false);
      } else {
        throw new Error('Failed to create text edit job');
      }
    } catch (error) {
      console.error('Error creating text edit job:', error);
      setError(error instanceof Error ? error.message : tAITextStoryEditor('errors.failedToEdit'));
      setIsLoading(false);
      editPurchase.refresh();
    }
  };

  const handleJobComplete = (result: {
    updatedChapters?: unknown[];
    totalChapters?: number;
    successfulEdits?: number;
    failedEdits?: number;
    tokensUsed?: number;
    timestamp?: string;
    [key: string]: unknown;
  }) => {
    console.log('✅ Text edit job completed:', result);
    setShowJobProgress(false);
    setCurrentJobId(null);

    // Handle different response types based on edit scope
    if (editScope === 'story') {
      // Full story edit - show results and redirect
      const storyEditData = {
        scope: 'story',
        updatedChapters: result.updatedChapters || [],
        totalChapters: result.totalChapters || 0,
        successfulEdits: result.successfulEdits || 0,
        failedEdits: result.failedEdits || 0,
        tokensUsed: result.tokensUsed || 0,
        timestamp: result.timestamp || new Date().toISOString(),
        autoSaved: true, // Indicate that changes were automatically saved
      };

      onEditSuccess(storyEditData);
    } else {
      // Single chapter edit
      onEditSuccess(result);
    }

    onClose();
  };

  const handleJobError = (error: string) => {
    console.error('❌ Text edit job failed:', error);
    setShowJobProgress(false);
    setCurrentJobId(null);
    setError(error || 'Text editing job failed');
  };

  const handleJobProgressClose = () => {
    // Only allow closing if job is completed or failed
    setShowJobProgress(false);
    setCurrentJobId(null);
  };

  if (!isOpen) return null;

  return (
    <ModalPortal>
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
        <div className="bg-white rounded-xl max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between p-6 border-b border-gray-200">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center">
                <Edit3 className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <h2 className="text-xl font-semibold text-gray-900">
                  {tAITextStoryEditor('title', { storyTitle: story.title })}
                </h2>
                <p className="text-sm text-gray-600">
                  {currentChapter
                    ? tAITextStoryEditor('chapterOption', {
                        number: currentChapter.chapterNumber,
                        title: currentChapter.title,
                      })
                    : tAITextStoryEditor('fullStoryTitle')}
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="w-10 h-10 rounded-lg border border-gray-200 flex items-center justify-center hover:bg-gray-50 transition-colors"
            >
              <X className="w-5 h-5 text-gray-600" />
            </button>
          </div>

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-6">
            <div className="space-y-6">
              {/* Scope Selection */}
              <div className="space-y-3">
                <label className="block text-sm font-medium text-gray-700">
                  {tAITextStoryEditor('editScopeLabel')}
                </label>
                <div className="flex space-x-4">
                  <label className="flex items-center">
                    <input
                      type="radio"
                      value="chapter"
                      checked={editScope === 'chapter'}
                      onChange={(e) => setEditScope(e.target.value as EditScope)}
                      disabled={!currentChapter && chapters.length === 0}
                      className="mr-2"
                    />
                    {tAITextStoryEditor('currentChapterOnly')}
                  </label>
                  <label className="flex items-center">
                    <input
                      type="radio"
                      value="story"
                      checked={editScope === 'story'}
                      onChange={(e) => setEditScope(e.target.value as EditScope)}
                      className="mr-2"
                    />
                    {tAITextStoryEditor('allChapters')}
                  </label>
                </div>
              </div>

              {/* Chapter Selection (when scope is chapter) */}
              {editScope === 'chapter' && chapters.length > 1 && (
                <div className="space-y-3">
                  <label className="block text-sm font-medium text-gray-700">
                    {tAITextStoryEditor('selectChapterLabel')}
                  </label>
                  <select
                    value={selectedChapter || ''}
                    onChange={(e) => setSelectedChapter(parseInt(e.target.value))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  >
                    {chapters.map((chapter) => (
                      <option key={chapter.id} value={chapter.chapterNumber}>
                        {tAITextStoryEditor('chapterOption', {
                          number: chapter.chapterNumber,
                          title: chapter.title,
                        })}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* User Request */}
              <div className="space-y-3">
                <label className="block text-sm font-medium text-gray-700">
                  {tAITextStoryEditor('editRequestLabel')}
                </label>
                <textarea
                  value={userRequest}
                  onChange={(e) => setUserRequest(e.target.value)}
                  placeholder={tAITextStoryEditor('requestPlaceholder')}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none"
                  rows={8}
                  maxLength={2000}
                />
                <div className="flex justify-between text-xs text-gray-500">
                  <span>
                    {tAITextStoryEditor('characterCount', { count: userRequest.length, max: 2000 })}
                  </span>
                </div>
              </div>

              <DirectEditPrice offer={editPurchase} />

              {/* Error Display */}
              {error && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                  <div className="flex items-center space-x-2">
                    <AlertCircle className="w-4 h-4 text-red-600" />
                    <span className="text-sm text-red-600">{error}</span>
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex justify-end space-x-3">
                <button
                  onClick={onClose}
                  className="px-4 py-2 text-gray-600 hover:text-gray-800 transition-colors"
                >
                  {tAITextStoryEditor('cancelButton')}
                </button>
                <button
                  onClick={handleTextEdit}
                  disabled={isLoading || !userRequest.trim() || !editPurchase.ready}
                  className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed flex items-center space-x-2 transition-colors"
                >
                  {isLoading ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-tAITextStoryEditor-transparent rounded-full animate-spin" />
                      <span>{tAITextStoryEditor('loading')}</span>
                    </>
                  ) : (
                    <>
                      <Zap className="w-4 h-4" />
                      <span>
                        {editPurchase.packs > 0 ? (
                          <CheckoutActionLabel
                            quote={editPurchase.checkout.quote}
                            fallback={tDirect('addEditsAndContinue')}
                          />
                        ) : (
                          tAITextStoryEditor('editButton')
                        )}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Job Progress Modal */}
        {showJobProgress && (
          <JobProgressModal
            isOpen={showJobProgress}
            onClose={handleJobProgressClose}
            jobId={currentJobId}
            jobType="text_edit"
            onComplete={handleJobComplete}
            onError={handleJobError}
          />
        )}
      </div>
    </ModalPortal>
  );
}
