import type { Metadata } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { Link } from '@/i18n/routing';
import { getCurrentAuthor } from '@/lib/auth';
import { buildAuthEntryPath } from '@/lib/auth-return';
import {
  findRecoverableSelfPrintOrder,
  findSelfPrintPurchase,
  loadSelfPrintFiles,
} from '@/lib/print/self-print-downloads';
import { SelfPrintRecoveryForm } from '@/components/self-print/SelfPrintRecoveryForm';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function SelfPrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; storyId: string }>;
  searchParams: Promise<{ run?: string | string[]; recoverOrder?: string | string[] }>;
}) {
  const { locale, storyId } = await params;
  const { run, recoverOrder } = await searchParams;
  if (
    !z.uuid().safeParse(storyId).success ||
    (run !== undefined && !z.uuid().safeParse(run).success) ||
    (recoverOrder !== undefined && !z.uuid().safeParse(recoverOrder).success) ||
    (run && recoverOrder)
  ) {
    notFound();
  }
  const runId = typeof run === 'string' ? run : undefined;
  const orderId = typeof recoverOrder === 'string' ? recoverOrder : undefined;
  const path = `/self-print/${storyId}${runId ? `?run=${runId}` : orderId ? `?recoverOrder=${orderId}` : ''}`;
  const author = await getCurrentAuthor();
  if (!author)
    redirect(`${buildAuthEntryPath(locale, 'sign-in', `/${locale}${path}`)}&auth_mode=sign-in`);

  if (orderId) {
    const order = await findRecoverableSelfPrintOrder(author.authorId, storyId, orderId);
    if (!order) notFound();
    if (order.status === 'consumed' && order.dispatchStatus !== 'pending') {
      if (!order.actionId) notFound();
      redirect(`/${locale}/self-print/${storyId}?run=${order.actionId}`);
    }
    return (
      <main className="mx-auto w-full max-w-2xl space-y-6 px-4 py-10 sm:px-6">
        <h1 className="text-3xl font-semibold">{order.storyTitle}</h1>
        {order.dispatchStatus === 'pending' && (
          <p>{(await getTranslations({ locale, namespace: 'Recovery' }))('dispatchReady')}</p>
        )}
        <SelfPrintRecoveryForm storyId={storyId} storyTitle={order.storyTitle} />
      </main>
    );
  }

  const [t, recovery, format, purchase] = await Promise.all([
    getTranslations({ locale, namespace: 'SelfPrintModal' }),
    getTranslations({ locale, namespace: 'Recovery' }),
    getFormatter({ locale }),
    findSelfPrintPurchase(author.authorId, storyId, runId),
  ]);
  let state: 'empty' | 'preparing' | 'ready' | 'archival' | 'unavailable' = 'empty';
  const pendingOrderId = purchase?.status === 'pending' ? purchase.directOrderId : null;
  if (purchase) {
    if (purchase.status === 'completed') {
      try {
        state = (await loadSelfPrintFiles(author.authorId, storyId, purchase.runId))
          ? 'ready'
          : 'archival';
      } catch {
        state = 'unavailable';
      }
    } else {
      state = 'preparing';
    }
  }

  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 px-4 py-10 sm:px-6">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold">{t('recovery.title')}</h1>
        {purchase && (
          <div className="space-y-1">
            <p className="text-lg">{purchase.storyTitle}</p>
            <p className="text-sm text-base-content/70">
              {t('recovery.requested', {
                date: format.dateTime(purchase.requestedAt, { dateStyle: 'medium' }),
              })}
            </p>
          </div>
        )}
      </header>
      <p>{pendingOrderId ? recovery('dispatchReady') : t(`recovery.${state}`)}</p>
      {purchase && state === 'ready' && (
        <div className="flex flex-col gap-3 sm:flex-row">
          {(['cover', 'interior'] as const).map((part) => (
            <a
              key={part}
              className="btn btn-primary"
              href={`/api/stories/${storyId}/self-print?run=${purchase.runId}&part=${part}`}
            >
              {t(`recovery.${part}`)}
            </a>
          ))}
        </div>
      )}
      {purchase?.deliveryStatus === 'delivered' && <p>{t('recovery.emailSent')}</p>}
      {purchase?.deliveryStatus === 'failed' && <p>{t('recovery.emailFailed')}</p>}
      {pendingOrderId && (
        <a
          className="btn btn-primary"
          href={`/${locale}/payment-return?directOrderId=${pendingOrderId}`}
        >
          {recovery('retryPurchase')}
        </a>
      )}
      {!pendingOrderId && (state === 'unavailable' || state === 'preparing') && (
        <a className="link link-primary" href={`/${locale}${path}`}>
          {t('recovery.refresh')}
        </a>
      )}
      {(state === 'unavailable' || state === 'archival') && (
        <Link className="link link-primary" href="/contactUs">
          {t('recovery.support')}
        </Link>
      )}
    </main>
  );
}
