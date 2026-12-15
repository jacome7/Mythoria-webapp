'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import {
  christmasGiftPhase,
  isMainlandPortugal,
  subscribeToChristmasGifts,
  type ChristmasGiftPhase,
  type GiftDestination,
} from '@/lib/christmas-gifts';

type Props = {
  initialPhase?: ChristmasGiftPhase;
  address?: GiftDestination | null;
};

export default function ChristmasDeliveryNotice({ initialPhase = 'hidden', address }: Props) {
  const phase = useSyncExternalStore(
    subscribeToChristmasGifts,
    () => christmasGiftPhase(Date.now()),
    () => initialPhase,
  );
  const locale = useLocale();
  const t = useTranslations('HomePage.christmasGifts');
  if (phase === 'hidden') return null;
  const message =
    phase === 'lastMinute'
      ? 'digitalAlternative'
      : address && !isMainlandPortugal(address)
        ? 'outsideMainland'
        : !address && locale === 'es-ES'
          ? 'deliveryBody'
          : 'printed.body';
  return (
    <p
      role="status"
      className="my-3 rounded-xl bg-primary/10 px-4 py-3 text-sm font-medium leading-relaxed text-base-content"
    >
      {t(message)}
    </p>
  );
}
