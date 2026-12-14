'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { SelfPrintModal } from './SelfPrintModal';

export function SelfPrintRecoveryForm({
  storyId,
  storyTitle,
}: {
  storyId: string;
  storyTitle: string;
}) {
  const [open, setOpen] = useState(true);
  const t = useTranslations('SelfPrintModal');
  return (
    <>
      <button className="btn btn-primary" onClick={() => setOpen(true)}>
        {t('actions.confirm')}
      </button>
      <SelfPrintModal
        isOpen={open}
        onClose={() => setOpen(false)}
        storyId={storyId}
        storyTitle={storyTitle}
        recoveringPaidOrder
      />
    </>
  );
}
