'use client';

import { CheckoutActionLabel } from '@/components/direct-payments/CheckoutActionLabel';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import AIImageEditor from './AIImageEditor';
import { DirectEditPrice, useEditPurchase } from './direct-payments/DirectEditPrice';

export type PremiumImageEditTarget = {
  firstPage: number;
  spreadId: string;
  side?: 'left' | 'right';
  imageUri: string;
  facingImageUri?: string;
  title: string;
  imageType: 'cover' | 'backcover' | 'chapter';
};

export default function PremiumSpreadEditor({
  storyId,
  bookTitle,
  revision,
  target,
  onClose,
  onEditionChanged,
}: {
  storyId: string;
  bookTitle: string;
  revision: string;
  target: PremiumImageEditTarget;
  onClose: () => void;
  onEditionChanged: () => Promise<void>;
}) {
  const t = useTranslations('PremiumBook');
  const tDirect = useTranslations('DirectPayments');
  const editPurchase = useEditPurchase(true, 'image_edits', 1);
  const [error, setError] = useState<'editError' | 'editRetryLater'>();
  const panorama = target.spreadId.startsWith('spread-') && !target.side;

  async function submit(instructions: string) {
    if (!editPurchase.ready) return;
    setError(undefined);
    try {
      const storageKey = `premium-edit:${storyId}:${revision}:${target.firstPage}:${target.side ?? 'spread'}`;
      const pending = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
      const correctionId =
        pending?.instructions?.trim() === instructions ? pending.id : crypto.randomUUID();
      const body = {
        expectedRevision: revision,
        correctionId,
        spreadId: target.spreadId,
        targetSide: target.side,
        artworkInstructions: instructions,
      };
      if (editPurchase.packs > 0) {
        await editPurchase.checkout.purchase({ kind: 'premium_edit', storyId, body });
        return;
      }
      sessionStorage.setItem(storageKey, JSON.stringify({ id: correctionId, instructions }));
      const response = await fetch(`/api/stories/${storyId}/premium/corrections`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (response.status === 402) editPurchase.refresh();
      if (response.status === 503) {
        const failure = await response.json().catch(() => null);
        if (failure?.error === 'premium_stage_busy' || failure?.error === 'edit_unavailable') {
          setError('editRetryLater');
          return;
        }
      }
      if (!response.ok) throw new Error('Premium image correction failed');
      await onEditionChanged();
      sessionStorage.removeItem(storageKey);
      onClose();
    } catch {
      setError('editError');
    }
  }

  return (
    <AIImageEditor
      isOpen
      onClose={onClose}
      story={{ storyId, title: bookTitle }}
      imageData={target}
      premiumEdit={{
        canSubmit: editPurchase.ready,
        maxLength: 1500,
        paymentDetails: <DirectEditPrice offer={editPurchase} />,
        warning: panorama ? t('editWarning') : undefined,
        error: error ? t(error) : undefined,
        applyLabel:
          editPurchase.packs > 0 ? (
            <CheckoutActionLabel
              quote={editPurchase.checkout.quote}
              fallback={tDirect('addEditsAndContinue')}
            />
          ) : (
            t('editApply')
          ),
        busyLabel: t('editBusy'),
        facingImageUri: target.facingImageUri,
        onSubmit: submit,
      }}
    />
  );
}
