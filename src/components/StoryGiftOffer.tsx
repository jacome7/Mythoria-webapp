'use client';

import Image from 'next/image';
import { useLocale, useTranslations } from 'next-intl';
import { priceDirectPrint } from '@/lib/direct-payments/catalog';
import type { PremiumBookReaderData } from '@/lib/premium-children-book/reader';
import { toAbsoluteImageUrl } from '@/utils/image-url';
import { formatEuros } from './direct-payments/checkout-client';
import ChristmasDeliveryNotice from './ChristmasDeliveryNotice';

type Props = {
  cover?: string;
  chapterCount: number;
  chapters: { imageThumbnailUri: string | null; imageUri: string | null }[];
  premiumBook?: PremiumBookReaderData;
  onPrint: () => void;
};

export default function StoryGiftOffer({
  cover,
  chapters,
  chapterCount,
  premiumBook,
  onPrint,
}: Props) {
  const t = useTranslations('HomePage.christmasGifts');
  const locale = useLocale();
  const pricing = useTranslations('DirectPayments.pricing');
  const format = premiumBook ? 'square' : 'softcover';
  const total = priceDirectPrint({ format, copies: 1, delivery: 'mail' }, chapterCount);
  const chapter = chapters.find((item) => item.imageThumbnailUri || item.imageUri);
  const spread = premiumBook?.pages.find((page) => page.kind === 'spread' && page.previewImage);
  const images = [
    premiumBook?.front ?? toAbsoluteImageUrl(cover),
    spread?.previewImage ?? toAbsoluteImageUrl(chapter?.imageThumbnailUri ?? chapter?.imageUri),
  ];

  return (
    <aside
      className="mx-auto my-3 max-w-3xl px-3 text-sm print:hidden"
      aria-label={t('giftAction')}
    >
      <div className="flex items-center justify-center gap-4 rounded-xl border border-base-300 bg-base-100 px-3 py-2">
        {images.some(Boolean) && (
          <div className="flex shrink-0 items-center -space-x-3" aria-hidden="true">
            {images.map(
              (src, index) =>
                src && (
                  <Image
                    key={`${index}-${src}`}
                    src={src}
                    alt=""
                    width={64}
                    height={80}
                    unoptimized
                    className={
                      index === 0
                        ? 'z-10 max-h-20 w-14 -rotate-6 rounded-sm shadow-md'
                        : 'max-h-20 w-14 rotate-6 rounded-sm shadow-md'
                    }
                  />
                ),
            )}
          </div>
        )}
        <div className="flex min-w-0 flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-4">
          <p>
            <strong className="block">{pricing(format)}</strong>
            {t('printOffer', { price: formatEuros(total, locale) })}
          </p>
          <button
            type="button"
            className="btn btn-primary btn-sm h-auto min-h-10 max-w-full py-2"
            onClick={onPrint}
          >
            {t('giftAction')}
          </button>
        </div>
      </div>
      <ChristmasDeliveryNotice />
    </aside>
  );
}
