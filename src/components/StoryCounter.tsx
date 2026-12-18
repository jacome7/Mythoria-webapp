'use client';

import ThemedArtwork from '@/components/ThemedArtwork';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import styles from './StoryCounter.module.css';
import { homepageAsset } from '@/constants/homepageAssets';

interface StoryCounterProps {
  count?: number | null;
  description?: string;
  className?: string;
  children?: ReactNode;
}

/** Homepage display only. The public count API stays the exact story-row total. */
const PUBLIC_STORY_DISPLAY_MULTIPLIER = 1.5;

function displayedPublicStoryCount(value: number): number | null {
  const scaled = Math.round(value * PUBLIC_STORY_DISPLAY_MULTIPLIER);
  return Number.isSafeInteger(scaled) && scaled >= 0 ? scaled : null;
}

const StoryCounter = ({ count, description, className, children }: StoryCounterProps) => {
  const tCommonStoryCounter = useTranslations('StoryCounter');
  const shouldFetchCount = count === undefined;
  const [storyCount, setStoryCount] = useState<number | null>(null);

  useEffect(() => {
    if (!shouldFetchCount) {
      return;
    }

    let activeRequest: AbortController | undefined;
    async function refreshCount() {
      activeRequest?.abort();
      const request = new AbortController();
      activeRequest = request;
      const { signal } = request;

      try {
        const response = await fetch('/api/stories?action=count', { signal });
        const value: unknown = response.ok ? (await response.json())?.count : null;
        if (!signal.aborted) {
          setStoryCount(
            typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
              ? displayedPublicStoryCount(value)
              : null,
          );
        }
      } catch {
        if (!signal.aborted) setStoryCount(null);
      }
    }

    void refreshCount();
    const intervalId = setInterval(refreshCount, 150_000);

    return () => {
      clearInterval(intervalId);
      activeRequest?.abort();
    };
  }, [shouldFetchCount]);

  const displayCount = count === undefined ? storyCount : count;
  if (shouldFetchCount && displayCount === null) return null;
  const displayDescription =
    description ?? tCommonStoryCounter('description', { count: displayCount ?? 0 });

  return (
    <>
      {children}
      <div className={`${styles.counterCard} ${className ?? ''}`}>
        <ThemedArtwork
          src={homepageAsset('sparkle_a.webp')}
          alt=""
          width={128}
          height={134}
          className={styles.starOne}
          aria-hidden="true"
        />
        <ThemedArtwork
          src={homepageAsset('sparkle_b.webp')}
          alt=""
          width={128}
          height={136}
          className={styles.starTwo}
          aria-hidden="true"
        />
        <div className={styles.counterContent}>
          <div className={styles.countGroup}>
            <div className={styles.countValue}>
              {displayCount?.toLocaleString() ?? tCommonStoryCounter('notAvailable')}
            </div>
            <div className={styles.countDescription}>{displayDescription}</div>
          </div>
          <ThemedArtwork
            src={homepageAsset('number_of_stories_icon.webp')}
            alt=""
            width={128}
            height={163}
            sizes="88px"
            className={styles.counterIcon}
            aria-hidden="true"
          />
        </div>
      </div>
    </>
  );
};

export default StoryCounter;
