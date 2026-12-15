'use client';
import { useEffect, useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useTrustpilot } from './TrustpilotConfig';

type Preference = { granted: boolean; revision: string; available: boolean };
export function TrustpilotInvitationPreference({ storyId }: { storyId?: string }) {
  const { invitations } = useTrustpilot();
  if (storyId && !invitations) return null;
  return <InvitationControl key={storyId} storyId={storyId} />;
}
function InvitationControl({ storyId }: { storyId?: string }) {
  const locale = useLocale();
  const t = useTranslations('Trustpilot');
  const description = useId();
  const [value, setValue] = useState<Preference | null>(null);
  const [status, setStatus] = useState<
    'invitationSaving' | 'invitationSaved' | 'invitationWithdrawn' | 'invitationError'
  >();
  const url =
    '/api/profile/trustpilot' + (storyId ? '?storyId=' + encodeURIComponent(storyId) : '');
  useEffect(() => {
    // Profile must still allow withdrawals while new invitations are paused.
    const controller = new AbortController();
    const signal = controller.signal;
    void fetch(url, { cache: 'no-store', signal })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!signal.aborted) setValue(data);
      })
      .catch(() => {
        if (!signal.aborted && !storyId) setStatus('invitationError');
      });
    return () => controller.abort();
  }, [storyId, url]);
  if (!value) return status === 'invitationError' ? <p role="alert">{t(status)}</p> : null;
  const { granted, revision, available } = value;
  async function save() {
    setStatus('invitationSaving');
    try {
      const response = await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ granted: !granted, revision }),
      });
      if (!response.ok) throw new Error();
      setValue(await response.json());
      setStatus(granted ? 'invitationWithdrawn' : 'invitationSaved');
    } catch {
      setStatus('invitationError');
    }
  }
  return (
    <div className="my-4 rounded-xl border border-primary/20 bg-base-100 p-4 text-left text-sm text-base-content">
      <label className="flex items-start gap-3 font-semibold">
        <input
          type="checkbox"
          className="checkbox checkbox-primary checkbox-sm shrink-0"
          aria-describedby={description}
          checked={granted}
          disabled={status === 'invitationSaving' || (!granted && !available)}
          onChange={save}
        />
        {t('invitationLabel')}
      </label>
      <p className="mt-2 leading-relaxed" id={description}>
        {t('invitationDescription')}{' '}
        <Link
          className="link"
          href={`/${locale}/privacy-policy`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('privacyLink')}
        </Link>
      </p>
      <span role="status">{status ? t(status) : null}</span>
    </div>
  );
}
