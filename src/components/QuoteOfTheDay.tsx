'use client';

import ThemedArtwork from '@/components/ThemedArtwork';
import { useLocale, useTranslations } from 'next-intl';
import { useState, useEffect } from 'react';
import styles from './QuoteOfTheDay.module.css';
import { homepageAsset } from '@/constants/homepageAssets';

const QUOTE_REFRESH_INTERVAL_MS = 10_000;
const QUOTE_FADE_DURATION_MS = 450;

const quotes = [
  {
    key: 'dahl',
    author: 'Roald Dahl',
  },
  {
    key: 'dicamillo',
    author: 'Kate DiCamillo',
  },
  {
    key: 'rukeyser',
    author: 'Muriel Rukeyser',
  },
  {
    key: 'martin',
    author: 'George R.R. Martin',
  },
  {
    key: 'rowling',
    author: 'J.K. Rowling',
  },
  {
    key: 'alexander',
    author: 'Lloyd Alexander',
  },
  {
    key: 'lewis',
    author: 'C.S. Lewis',
  },
  {
    key: 'didion',
    author: 'Joan Didion',
  },
  {
    key: 'leguin',
    author: 'Ursula K. Le Guin',
  },
  {
    key: 'sanderson',
    author: 'Brandon Sanderson',
  },
] as const;

const getRandomQuoteIndex = (currentIndex?: number) => {
  if (quotes.length <= 1) {
    return 0;
  }

  let nextIndex = Math.floor(Math.random() * quotes.length);

  while (nextIndex === currentIndex) {
    nextIndex = Math.floor(Math.random() * quotes.length);
  }

  return nextIndex;
};

export default function QuoteOfTheDay() {
  const t = useTranslations('HomePage.literaryQuotes');
  const locale = useLocale();
  const [quoteIndex, setQuoteIndex] = useState(0);
  const [isCardVisible, setIsCardVisible] = useState(false);
  const [isQuoteVisible, setIsQuoteVisible] = useState(false);
  const currentQuote = quotes[quoteIndex];

  useEffect(() => {
    setQuoteIndex(getRandomQuoteIndex());

    const revealTimeout = window.setTimeout(() => {
      setIsCardVisible(true);
      setIsQuoteVisible(true);
    }, 50);

    return () => window.clearTimeout(revealTimeout);
  }, []);

  useEffect(() => {
    let fadeTimeout: number | undefined;

    const interval = window.setInterval(() => {
      setIsQuoteVisible(false);

      fadeTimeout = window.setTimeout(() => {
        setQuoteIndex((currentIndex) => getRandomQuoteIndex(currentIndex));
        setIsQuoteVisible(true);
      }, QUOTE_FADE_DURATION_MS);
    }, QUOTE_REFRESH_INTERVAL_MS);

    return () => {
      window.clearInterval(interval);

      if (fadeTimeout) {
        window.clearTimeout(fadeTimeout);
      }
    };
  }, []);

  return (
    <section className="my-16">
      <div className="container mx-auto px-4">
        <div className={`${styles.card} ${isCardVisible ? styles.visible : styles.hidden}`}>
          <ThemedArtwork
            src={homepageAsset('cloud_small.webp')}
            alt=""
            width={200}
            height={135}
            sizes="130px"
            className={styles.cloudLeft}
            aria-hidden="true"
          />
          <ThemedArtwork
            src={homepageAsset('cloud_small.webp')}
            alt=""
            width={200}
            height={135}
            sizes="130px"
            className={styles.cloudRight}
            aria-hidden="true"
          />
          <ThemedArtwork
            src={homepageAsset('sparkle_a.webp')}
            alt=""
            width={128}
            height={134}
            sizes="36px"
            className={styles.starLeft}
            aria-hidden="true"
          />
          <ThemedArtwork
            src={homepageAsset('sparkle_c.webp')}
            alt=""
            width={128}
            height={127}
            sizes="34px"
            className={styles.starRight}
            aria-hidden="true"
          />
          <blockquote
            className={`${styles.quote} ${isQuoteVisible ? styles.quoteVisible : styles.quoteHidden}`}
          >
            <p className="font-display text-2xl italic leading-relaxed text-[color:var(--pc-navy)] md:text-3xl">
              &ldquo;{t(currentQuote.key)}&rdquo;
            </p>
            <footer className="mt-6 font-display text-xl font-bold text-[color:var(--pc-navy)]">
              — {currentQuote.author}
              {locale !== 'en-US' && (
                <span className="block mt-1 text-sm font-normal">{t('translation')}</span>
              )}
            </footer>
          </blockquote>
        </div>
      </div>
    </section>
  );
}
