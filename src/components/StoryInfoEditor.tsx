'use client';

import { useEffect, useState } from 'react';
import { BookOpen, Globe, Heart, ImageIcon, Save, User } from 'lucide-react';
import Image from 'next/image';
import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '@/utils/date';
import { toAbsoluteImageUrl } from '../utils/image-url';
import { GraphicalStyle } from '@/types/story-enums';
import StoryTextField from './StoryTextField';

interface Story {
  storyId: string;
  title: string;
  synopsis?: string;
  dedicationMessage?: string;
  customAuthor?: string;
  coverUri?: string;
  backcoverUri?: string;
  targetAudience?: string;
  graphicalStyle?: string;
  storyLanguage?: string;
  createdAt: string;
  updatedAt: string;
}

interface StoryInfoEditorProps {
  story: Story;
  onSave: (updates: Partial<Story>) => Promise<void>;
  onEditCover: () => void;
  onEditBackcover: () => void;
  isLoading?: boolean;
  onTranslateClick?: () => void;
}

const getStoryFormData = (story: Story) => ({
  title: story.title || '',
  synopsis: story.synopsis || '',
  dedicationMessage: story.dedicationMessage || '',
  customAuthor: story.customAuthor || '',
  targetAudience: story.targetAudience || '',
});

export default function StoryInfoEditor({
  story,
  onSave,
  onEditCover,
  onEditBackcover,
  isLoading = false,
  onTranslateClick,
}: StoryInfoEditorProps) {
  const locale = useLocale();
  const tStoryInfoEditor = useTranslations('StoryInfoEditor');
  const tGraphicalStyles = useTranslations('GraphicalStyles');

  const graphicalStyleLabel =
    story.graphicalStyle &&
    Object.values(GraphicalStyle).includes(story.graphicalStyle as GraphicalStyle)
      ? tGraphicalStyles(story.graphicalStyle as GraphicalStyle)
      : story.graphicalStyle?.replaceAll('_', ' ');

  const [formData, setFormData] = useState(() => getStoryFormData(story));

  useEffect(() => {
    setFormData(getStoryFormData(story));
  }, [story]);

  // Compute if there are unsaved changes (derived state)
  const hasUnsavedChanges =
    formData.title !== (story.title || '') ||
    formData.synopsis !== (story.synopsis || '') ||
    formData.dedicationMessage !== (story.dedicationMessage || '') ||
    formData.customAuthor !== (story.customAuthor || '') ||
    formData.targetAudience !== (story.targetAudience || '');

  const handleInputChange = (field: string, value: string) => {
    setFormData((prev) => ({
      ...prev,
      [field]: value,
    }));
  };

  const handleSave = async () => {
    if (!hasUnsavedChanges) return;

    try {
      await onSave(formData);
    } catch (error) {
      console.error(tStoryInfoEditor('logging.errorSavingStoryInfo'), error);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:flex-wrap">
        <h2 className="text-2xl font-bold flex items-center gap-2">
          <BookOpen className="w-6 h-6" />
          {tStoryInfoEditor('title')}
        </h2>
        <button
          onClick={handleSave}
          disabled={isLoading || !hasUnsavedChanges}
          className="btn btn-primary h-auto min-h-11 whitespace-normal py-2"
        >
          {isLoading ? (
            <span className="loading loading-spinner loading-sm"></span>
          ) : (
            <Save className="w-4 h-4" />
          )}
          {isLoading ? tStoryInfoEditor('saving') : tStoryInfoEditor('saveButton')}
        </button>
      </div>

      <div className="space-y-6">
        {/* Text Fields */}
        <div className="space-y-6">
          {/* Title */}
          <div className="space-y-2">
            <label
              htmlFor="edit-storyTitle"
              className="block text-sm font-medium text-base-content"
            >
              {tStoryInfoEditor('storyTitle')}
            </label>
            <input
              type="text"
              id="edit-storyTitle"
              value={formData.title}
              onChange={(e) => handleInputChange('title', e.target.value)}
              className="input input-bordered w-full"
              placeholder={tStoryInfoEditor('titlePlaceholder')}
            />
          </div>

          {/* Synopsis */}
          <StoryTextField
            label={tStoryInfoEditor('synopsis')}
            value={formData.synopsis}
            onChange={(value) => handleInputChange('synopsis', value)}
            className="h-24"
            placeholder={tStoryInfoEditor('synopsisPlaceholder')}
          />

          {/* Dedication Message */}
          <StoryTextField
            label={
              <>
                <Heart className="w-4 h-4" aria-hidden="true" />
                {tStoryInfoEditor('dedicationMessage')}
              </>
            }
            value={formData.dedicationMessage}
            onChange={(value) => handleInputChange('dedicationMessage', value)}
            className="h-20"
            placeholder={tStoryInfoEditor('dedicationPlaceholder')}
          />

          {/* Custom Author */}
          <div className="space-y-2">
            <label
              htmlFor="edit-authorName"
              className="block text-sm font-medium text-base-content flex items-center gap-2"
            >
              <User className="w-4 h-4" />
              {tStoryInfoEditor('authorName')}
            </label>
            <input
              type="text"
              id="edit-authorName"
              value={formData.customAuthor}
              onChange={(e) => handleInputChange('customAuthor', e.target.value)}
              className="input input-bordered w-full"
              placeholder={tStoryInfoEditor('authorPlaceholder')}
            />
          </div>

          {/* Target Audience */}
          <div className="space-y-2">
            <label
              htmlFor="edit-targetAudience"
              className="block text-sm font-medium text-base-content"
            >
              {tStoryInfoEditor('targetAudience')}
            </label>
            <select
              id="edit-targetAudience"
              value={formData.targetAudience}
              onChange={(e) => handleInputChange('targetAudience', e.target.value)}
              className="select select-bordered w-full"
            >
              <option value="">{tStoryInfoEditor('targetAudiencePlaceholder')}</option>
              <option value="children_0-2">
                {tStoryInfoEditor('targetAudienceOptions.children_0-2')}
              </option>
              <option value="children_3-6">
                {tStoryInfoEditor('targetAudienceOptions.children_3-6')}
              </option>
              <option value="children_7-10">
                {tStoryInfoEditor('targetAudienceOptions.children_7-10')}
              </option>
              <option value="children_11-14">
                {tStoryInfoEditor('targetAudienceOptions.children_11-14')}
              </option>
              <option value="young_adult_15-17">
                {tStoryInfoEditor('targetAudienceOptions.young_adult_15-17')}
              </option>
              <option value="adult_18+">
                {tStoryInfoEditor('targetAudienceOptions.adult_18+')}
              </option>
              <option value="all_ages">{tStoryInfoEditor('targetAudienceOptions.all_ages')}</option>
            </select>
          </div>
        </div>

        {/* Cover Images Section */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Front Cover */}
          <div className="space-y-2">
            <label className="block text-sm font-medium text-base-content">
              {tStoryInfoEditor('frontCover')}
            </label>
            <div className="border-2 border-dashed border-base-300 rounded-lg p-4 text-center w-full">
              {story.coverUri ? (
                <div className="space-y-2">
                  <div className="relative mx-auto max-h-48 w-fit">
                    <Image
                      src={toAbsoluteImageUrl(story.coverUri) || ''}
                      alt={tStoryInfoEditor('altTexts.storyCover')}
                      width={200}
                      height={300}
                      className="max-h-48 rounded-lg object-contain"
                    />
                  </div>
                  <button onClick={onEditCover} className="btn btn-sm btn-outline">
                    <ImageIcon className="w-4 h-4" />
                    {tStoryInfoEditor('editCover')}
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <ImageIcon className="w-12 h-12 mx-auto text-base-content/30" />
                  <p className="text-sm text-base-content/70">{tStoryInfoEditor('noCoverImage')}</p>
                  <button onClick={onEditCover} className="btn btn-sm btn-primary">
                    <ImageIcon className="w-4 h-4" />
                    {tStoryInfoEditor('addCover')}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Back Cover */}
          <div className="space-y-2">
            <label className="block text-sm font-medium text-base-content">
              {tStoryInfoEditor('backCover')}
            </label>
            <div className="border-2 border-dashed border-base-300 rounded-lg p-4 text-center w-full">
              {story.backcoverUri ? (
                <div className="space-y-2">
                  <div className="relative mx-auto max-h-48 w-fit">
                    <Image
                      src={toAbsoluteImageUrl(story.backcoverUri) || ''}
                      alt={tStoryInfoEditor('altTexts.storyBackCover')}
                      width={200}
                      height={300}
                      className="max-h-48 rounded-lg object-contain"
                    />
                  </div>
                  <button onClick={onEditBackcover} className="btn btn-sm btn-outline">
                    <ImageIcon className="w-4 h-4" />
                    {tStoryInfoEditor('editBackCover')}
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <ImageIcon className="w-12 h-12 mx-auto text-base-content/30" />
                  <p className="text-sm text-base-content/70">{tStoryInfoEditor('noBackCover')}</p>
                  <button onClick={onEditBackcover} className="btn btn-sm btn-primary">
                    <ImageIcon className="w-4 h-4" />
                    {tStoryInfoEditor('addBackCover')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Story Info */}
        <div className="bg-base-200 rounded-lg p-4 space-y-2">
          <h3 className="font-medium">{tStoryInfoEditor('storyDetails')}</h3>
          <div className="space-y-1 text-sm">
            <div className="flex justify-between items-center">
              <span className="text-base-content/70">{tStoryInfoEditor('language')}</span>
              <span className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={onTranslateClick}
                  aria-label={tStoryInfoEditor('translate')}
                  title={tStoryInfoEditor('translate')}
                >
                  <Globe className="w-4 h-4" />
                  <span className="ml-1 hidden sm:inline">{tStoryInfoEditor('translate')}</span>
                </button>
                <span>{story.storyLanguage || '—'}</span>
              </span>
            </div>
            <div className="flex flex-wrap gap-x-2 justify-between">
              <span className="text-base-content/70">
                {tStoryInfoEditor('graphicalStyleLabel')}
              </span>
              <span>{graphicalStyleLabel || tStoryInfoEditor('notSpecified')}</span>
            </div>
            <div className="flex flex-wrap gap-x-2 justify-between">
              <span className="text-base-content/70">{tStoryInfoEditor('created')}</span>
              <span>{formatDate(story.createdAt, { locale })}</span>
            </div>
            <div className="flex flex-wrap gap-x-2 justify-between">
              <span className="text-base-content/70">{tStoryInfoEditor('lastUpdated')}</span>
              <span>{formatDate(story.updatedAt, { locale })}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
