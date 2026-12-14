'use client';

import { useTranslations, useLocale } from 'next-intl';
import { useState, useEffect, useCallback, useId, useMemo } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ChevronDown, X } from 'lucide-react';
import { getAllGraphicalStyles } from '@/types/story-enums';
import styles from './GetInspiredPage.module.css';

const FILTER_GROUPS = ['targetAudience', 'graphicalStyle', 'storyLanguage'] as const;
type FilterGroup = (typeof FILTER_GROUPS)[number];
type Filters = Record<FilterGroup, string[]>;

const FILTER_OPTIONS: Filters = {
  targetAudience: [
    'children_0-2',
    'children_3-6',
    'children_7-10',
    'children_11-14',
    'young_adult_15-17',
    'adult_18+',
    'all_ages',
  ],
  graphicalStyle: getAllGraphicalStyles(),
  storyLanguage: ['en-US', 'pt-PT', 'es-ES', 'fr-FR', 'de-DE'],
};

// StarRating component
const StarRating = ({ rating, count }: { rating: number | null; count: number | null }) => {
  // Handle null/undefined ratings
  if (!rating || !count || count === 0) {
    return null;
  }

  // Ensure rating is a valid number
  const validRating = typeof rating === 'number' ? rating : 0;
  const validCount = typeof count === 'number' ? count : 0;

  const fullStars = Math.floor(validRating);
  const hasHalfStar = validRating % 1 >= 0.5;
  const emptyStars = 5 - fullStars - (hasHalfStar ? 1 : 0);

  return (
    <div className="flex items-center gap-1 justify-center">
      <div className="flex">
        {/* Full stars */}
        {Array.from({ length: fullStars }).map((_, i) => (
          <svg
            key={`full-${i}`}
            className="w-4 h-4 text-yellow-400 fill-current"
            viewBox="0 0 20 20"
          >
            <path d="M10 15l-5.878 3.09 1.123-6.545L0 6.91l6.564-.955L10 0l3.436 5.955L20 6.91l-5.245 4.635L15.878 18z" />
          </svg>
        ))}
        {/* Half star */}
        {hasHalfStar && (
          <div className="relative">
            <svg className="w-4 h-4 text-gray-300 fill-current" viewBox="0 0 20 20">
              <path d="M10 15l-5.878 3.09 1.123-6.545L0 6.91l6.564-.955L10 0l3.436 5.955L20 6.91l-5.245 4.635L15.878 18z" />
            </svg>
            <div className="absolute inset-0 overflow-hidden w-1/2">
              <svg className="w-4 h-4 text-yellow-400 fill-current" viewBox="0 0 20 20">
                <path d="M10 15l-5.878 3.09 1.123-6.545L0 6.91l6.564-.955L10 0l3.436 5.955L20 6.91l-5.245 4.635L15.878 18z" />
              </svg>
            </div>
          </div>
        )}
        {/* Empty stars */}
        {Array.from({ length: emptyStars }).map((_, i) => (
          <svg
            key={`empty-${i}`}
            className="w-4 h-4 text-gray-300 fill-current"
            viewBox="0 0 20 20"
          >
            <path d="M10 15l-5.878 3.09 1.123-6.545L0 6.91l6.564-.955L10 0l3.436 5.955L20 6.91l-5.245 4.635L15.878 18z" />
          </svg>
        ))}
      </div>
      <span className="text-sm text-gray-600 ml-1">
        {validRating.toFixed(1)} ({validCount})
      </span>
    </div>
  );
};

export interface FeaturedStory {
  storyId: string;
  title: string;
  slug: string;
  featureImageUri: string | null;
  author: string;
  createdAt: string;
  targetAudience?: string;
  graphicalStyle?: string;
  storyLanguage?: string;
  averageRating?: number | null;
  ratingCount?: number | null;
}

export default function GetInspiredPageClient({
  initialStories,
}: {
  initialStories: FeaturedStory[];
}) {
  const locale = useLocale();
  const tGetInspiredPage = useTranslations('GetInspiredPage');
  const filterId = useId();
  const [featuredStories, setFeaturedStories] = useState<FeaturedStory[]>(initialStories);
  const [loading, setLoading] = useState(initialStories.length === 0);
  const [openFilter, setOpenFilter] = useState<FilterGroup | null>(null);
  const [filters, setFilters] = useState<Filters>({
    targetAudience: [],
    graphicalStyle: [],
    storyLanguage: [],
  });

  const loadFeaturedStories = useCallback(async () => {
    try {
      setLoading(true);
      const response = await fetch('/api/stories/featured');
      if (response.ok) {
        const data = await response.json();
        setFeaturedStories(data.stories || []);
      }
    } catch (error) {
      console.error('Error fetching featured stories:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialStories.length === 0) loadFeaturedStories();
  }, [initialStories.length, loadFeaturedStories]);

  const filteredStories = useMemo(
    () =>
      featuredStories.filter((story) =>
        FILTER_GROUPS.every((group) => {
          const value = story[group];
          return filters[group].length === 0 || (value && filters[group].includes(value));
        }),
      ),
    [featuredStories, filters],
  );

  const handleFilterToggle = (filterType: keyof Filters, value: string) => {
    setFilters((prev) => {
      const currentFilters = prev[filterType];
      const newFilters = currentFilters.includes(value)
        ? currentFilters.filter((item) => item !== value)
        : [...currentFilters, value];

      return {
        ...prev,
        [filterType]: newFilters,
      };
    });
  };

  const clearAllFilters = () => {
    setFilters({
      targetAudience: [],
      graphicalStyle: [],
      storyLanguage: [],
    });
  };

  const hasActiveFilters = Object.values(filters).some((filterArray) => filterArray.length > 0);
  const getStoryHref = (story: FeaturedStory) => `/${locale}/p/${story.slug}`;

  return (
    <div className="min-h-screen bg-base-100">
      {/* Gallery Section */}
      <div className="container mx-auto px-4 pt-8 sm:pt-16 pb-16">
        <div className="text-center mb-6 sm:mb-12">
          <h1 className="text-3xl sm:text-5xl font-bold text-primary text-balance [overflow-wrap:anywhere]">
            {tGetInspiredPage('gallery.title')}
          </h1>
          <p className="text-xl mt-4 text-gray-700">{tGetInspiredPage('gallery.subtitle')}</p>
        </div>

        {/* Filter Section */}
        <div className="mx-auto mb-8 max-w-6xl rounded-xl bg-white p-4 shadow-lg sm:p-6">
          <div className="mb-4 flex min-h-11 flex-wrap items-center justify-between gap-2 sm:mb-6">
            <h2 className={`${styles.filterTitle} text-2xl`}>
              {tGetInspiredPage('filters.title')}
            </h2>
            {hasActiveFilters && (
              <button type="button" onClick={clearAllFilters} className={styles.clearFiltersButton}>
                {tGetInspiredPage('filters.clearAll')}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-3 md:gap-6">
            {FILTER_GROUPS.map((group) => {
              const isOpen = openFilter === group;
              const triggerId = `${filterId}-${group}`;
              const optionsId = `${triggerId}-options`;
              return (
                <div key={group} className="min-w-0">
                  <button
                    id={triggerId}
                    type="button"
                    aria-controls={optionsId}
                    aria-expanded={isOpen}
                    onClick={() => setOpenFilter(isOpen ? null : group)}
                    className={styles.filterTrigger}
                  >
                    <span>{tGetInspiredPage(`filters.${group}`)}</span>
                    <span aria-hidden="true" className="flex shrink-0 items-center gap-2">
                      {filters[group].length > 0 && (
                        <span className={styles.filterCountBadge}>{filters[group].length}</span>
                      )}
                      <ChevronDown className={`size-4 ${isOpen ? 'rotate-180' : ''}`} />
                    </span>
                  </button>
                  <div
                    id={optionsId}
                    role="group"
                    aria-labelledby={triggerId}
                    hidden={!isOpen}
                    className={`${styles.filterOptions} mt-2 rounded-lg border p-1`}
                  >
                    {FILTER_OPTIONS[group].map((option) => (
                      <label key={option} className={styles.filterOption}>
                        <input
                          type="checkbox"
                          className="checkbox checkbox-primary checkbox-sm shrink-0"
                          checked={filters[group].includes(option)}
                          onChange={() => handleFilterToggle(group, option)}
                        />
                        <span>{tGetInspiredPage(`${group}.${option}`)}</span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {hasActiveFilters && (
            <div className="mt-4 flex flex-wrap gap-2 border-t border-gray-200 pt-4">
              {FILTER_GROUPS.flatMap((group) =>
                filters[group].map((filter) => {
                  const label = tGetInspiredPage(`${group}.${filter}`);
                  return (
                    <button
                      key={`${group}-${filter}`}
                      type="button"
                      aria-label={tGetInspiredPage('filters.remove', { label })}
                      onClick={() => handleFilterToggle(group, filter)}
                      className={styles.activeFilterPill}
                    >
                      <span>{label}</span>
                      <X aria-hidden="true" className="size-4 shrink-0" />
                    </button>
                  );
                }),
              )}
            </div>
          )}
        </div>

        <p
          role="status"
          className={hasActiveFilters ? 'mb-8 text-center text-sm text-gray-500' : 'sr-only'}
        >
          {hasActiveFilters &&
            tGetInspiredPage('gallery.filterResults', {
              count: filteredStories.length,
              total: featuredStories.length,
            })}
        </p>

        {loading ? (
          /* Loading State */
          <div className="flex justify-center items-center py-16">
            <span className="loading loading-spinner loading-lg"></span>
          </div>
        ) : filteredStories.length > 0 ? (
          /* Featured Stories Gallery */
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8 max-w-6xl mx-auto mb-12">
            {filteredStories.map((story) => (
              <div
                key={story.storyId}
                className="card bg-white shadow-xl hover:shadow-2xl transition-all duration-300 hover:-translate-y-2"
              >
                <figure className="px-4 pt-4">
                  <Link href={getStoryHref(story)} className="block w-full">
                    <div className="relative w-full h-80 rounded-xl overflow-hidden cursor-pointer">
                      <Image
                        src={story.featureImageUri || '/Mythoria-logo-white-512x336.jpg'}
                        alt={tGetInspiredPage('gallery.storyCoverAlt')}
                        fill
                        sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                        className="object-cover hover:scale-105 transition-transform duration-300"
                        onError={(e: React.SyntheticEvent<HTMLImageElement>) => {
                          // Fallback to placeholder if image fails to load
                          try {
                            (e.currentTarget as HTMLImageElement).src =
                              '/Mythoria-logo-white-512x336.jpg';
                          } catch {}
                        }}
                      />
                    </div>
                  </Link>
                </figure>
                <div className="card-body text-center">
                  <h3 className="card-title justify-center text-lg font-bold text-gray-800">
                    {story.title}
                  </h3>
                  <p className="text-gray-600 mb-2">
                    {tGetInspiredPage('gallery.createdBy')}{' '}
                    <span className="font-semibold">{story.author}</span>
                  </p>

                  {/* Star Rating - only show if story has ratings */}
                  {story.averageRating && story.ratingCount && story.ratingCount > 0 && (
                    <div className="mb-3">
                      <StarRating rating={story.averageRating} count={story.ratingCount} />
                    </div>
                  )}

                  {/* Story metadata badges */}
                  <div className={styles.storyMetadataTags}>
                    {story.targetAudience && (
                      <div className={styles.storyMetadataTag}>
                        {tGetInspiredPage(`targetAudience.${story.targetAudience}`)}
                      </div>
                    )}
                    {story.graphicalStyle && (
                      <div className={styles.storyMetadataTag}>
                        {tGetInspiredPage(`graphicalStyle.${story.graphicalStyle}`)}
                      </div>
                    )}
                    {story.storyLanguage && (
                      <div className={styles.storyMetadataTag}>
                        {tGetInspiredPage(`storyLanguage.${story.storyLanguage}`)}
                      </div>
                    )}
                  </div>

                  <div className="card-actions justify-center">
                    <Link href={getStoryHref(story)} className="btn btn-primary btn-sm">
                      {tGetInspiredPage('gallery.viewStory')}
                    </Link>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          /* Empty State */
          <div className="text-center py-16">
            <div className="max-w-md mx-auto">
              <div className="mb-8">
                <svg
                  className="mx-auto h-24 w-24 text-gray-400"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.746 0 3.332.477 4.5 1.253v13C19.832 18.477 18.246 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"
                  />
                </svg>
              </div>
              <h3 className="text-xl font-semibold text-gray-800 mb-4">
                {hasActiveFilters
                  ? tGetInspiredPage('emptyState.noStoriesMatch')
                  : tGetInspiredPage('gallery.emptyTitle')}
              </h3>
              <p className="text-gray-600 mb-8">
                {hasActiveFilters
                  ? tGetInspiredPage('emptyState.tryAdjustingFilters')
                  : tGetInspiredPage('gallery.emptyMessage')}
              </p>
              {hasActiveFilters ? (
                <button onClick={clearAllFilters} className="btn btn-secondary">
                  {tGetInspiredPage('filters.clearAll')}
                </button>
              ) : (
                <Link href={`/${locale}/my-stories`} className="btn btn-primary">
                  {tGetInspiredPage('gallery.createStory')}
                </Link>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
