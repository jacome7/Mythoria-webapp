import { and, desc, eq, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  directOrders,
  directWalletLedger as entries,
  directOrderRefunds as refunds,
  printFulfillments,
  printRequests,
  productGenerationRequests,
  stories,
} from '@/db/schema';
import {
  directOrderWalletRelease,
  directOrderWalletReleaseMatch,
  getDirectBalance,
} from '@/lib/direct-payments/entitlements';
import { euroCopy } from '@/lib/direct-content';
import { paymentService } from '@/db/services';
import { getTranslations } from 'next-intl/server';
import DirectRefundChoice from './DirectRefundChoice';
import { printOrderPath } from '@/lib/print/order-links';
import { directPrintRequestMatch, directPrintFulfillmentMatch } from '@/lib/print/direct-checkout';
import { DIRECT_EDIT_PACK_UNITS, type DirectProduct } from '@/lib/direct-payments/catalog';

type Payment = Awaited<ReturnType<typeof paymentService.getUserPaymentHistory>>[number];

export default async function EuroHistory({
  locale,
  authorId,
}: {
  locale: string;
  authorId: string;
}) {
  const [orders, ledger, balance, payments, t, d, recovery] = await Promise.all([
    db
      .select({
        order: directOrders,
        title: stories.title,
        printStatus: printFulfillments.status,
        printTicketId: printFulfillments.ticketId,
        generationStatus: productGenerationRequests.status,
        walletReleaseCents: directOrderWalletRelease.amountCents,
        refundPending: sql<boolean>`exists (select 1 from ${refunds} where ${refunds.orderId} = ${directOrders.id} and ${refunds.status} in ('pending','requires_action'))`,
      })
      .from(directOrders)
      .leftJoin(
        stories,
        and(eq(stories.storyId, directOrders.targetId), eq(stories.authorId, authorId)),
      )
      .leftJoin(printRequests, directPrintRequestMatch)
      .leftJoin(printFulfillments, directPrintFulfillmentMatch)
      .leftJoin(
        productGenerationRequests,
        and(
          eq(productGenerationRequests.runId, directOrders.actionId),
          eq(productGenerationRequests.authorId, directOrders.authorId),
          eq(productGenerationRequests.storyId, directOrders.targetId),
          eq(productGenerationRequests.fundingSource, 'direct_payment'),
          or(
            and(
              eq(directOrders.product, 'audiobook'),
              eq(productGenerationRequests.actionType, 'audiobook_generation'),
            ),
            and(
              eq(directOrders.product, 'self_print'),
              eq(productGenerationRequests.actionType, 'self_print'),
            ),
          ),
        ),
      )
      .leftJoin(directOrderWalletRelease, directOrderWalletReleaseMatch)
      .where(eq(directOrders.authorId, authorId))
      .orderBy(desc(directOrders.createdAt))
      .limit(100),
    db
      .select({
        entry: entries,
        product: directOrders.product,
        status: directOrders.status,
        // PostgreSQL computes this before LIMIT, including older activity.
        after:
          sql<number>`sum(${entries.amountCents}) over (order by ${entries.createdAt}, ${entries.entryId} rows unbounded preceding)`.mapWith(
            Number,
          ),
      })
      .from(entries)
      .leftJoin(
        directOrders,
        and(eq(directOrders.id, entries.orderId), eq(directOrders.authorId, authorId)),
      )
      .where(eq(entries.authorId, authorId))
      .orderBy(desc(entries.createdAt), desc(entries.entryId))
      .limit(100),
    getDirectBalance(authorId),
    paymentService.getUserPaymentHistory(authorId, 100),
    getTranslations({ locale, namespace: 'CreditsAndPayments' }),
    getTranslations({ locale, namespace: 'DirectPayments' }),
    getTranslations({ locale, namespace: 'Recovery' }),
  ]);
  const c = euroCopy(locale);
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
  const eur = (amount: number) => money.format(amount / 100);
  const date = (at: Date) =>
    at.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  const name = (product: DirectProduct) =>
    product === 'ebook' || product === 'premium_ebook' ? d(`pricing.${product}.title`) : c[product];
  const invoice = (payment?: Payment) => {
    if (!payment) return null;
    const doc = payment.fiscalDocument;
    const url = doc?.pdfUrl;
    if (url)
      return (
        <div className="flex flex-wrap gap-2 items-center">
          <a
            href={url}
            className="btn btn-outline btn-primary btn-sm h-auto min-h-10 whitespace-normal"
          >
            {d('openInvoice')}
          </a>
          {doc.fullDocNumber && (
            <span className="text-sm [overflow-wrap:anywhere]">{doc.fullDocNumber}</span>
          )}
        </div>
      );
    return payment.status === 'completed' ? (
      <p className="text-sm">
        {doc && doc.status !== 'issued' && t.has(`invoiceStatus.${doc.status}`)
          ? t(`invoiceStatus.${doc.status}`)
          : d('invoiceUnavailable')}
      </p>
    ) : null;
  };
  const paymentStatus = (p: Payment) =>
    ({
      completed: d('paid'),
      processing: d('processing'),
      pending: c.pending_payment,
      failed: d('failed'),
      cancelled: d('paymentCancelled'),
      expired: d('paymentExpired'),
    })[p.status];
  const matched = new Set(orders.map(({ order }) => order.paymentOrderId));
  const movements = {
    forfeit: d('forfeited'),
    legacy_migration: d('migrationEntry'),
    grant: d('grantEntry'),
    reserve: d('reserveEntry'),
    release: d('releaseEntry'),
    refund_to_balance: d('credited'),
  };
  const card =
    'min-w-0 space-y-3 rounded-2xl border border-base-300 bg-base-100 p-4 [overflow-wrap:anywhere]';
  return (
    <main className="mx-auto max-w-3xl px-4 py-8 space-y-5">
      <h1 className="text-3xl font-semibold">{c.title}</h1>
      <section className="rounded-2xl bg-base-200 p-5 space-y-2">
        <h2>{t('currentBalance')}</h2>
        <strong className="block text-4xl text-primary">{eur(balance.balanceCents)}</strong>
        {balance.freeEbooks > 0 && <p className="font-semibold">{d('freeBookAvailable')}</p>}
        <p>
          {d('imageBalance', { free: balance.freeImageEdits, paid: balance.purchasedImageEdits })}
        </p>
        <p>{d('textBalance', { free: balance.freeTextEdits, paid: balance.purchasedTextEdits })}</p>
        <p className="text-sm">{c.wallet}</p>
        <a href={`/${locale}/pricing`} className="link link-primary">
          {c.prices}
        </a>
      </section>
      <h2 className="text-xl font-semibold">{d('purchases')}</h2>
      {!orders.length && !payments.length && <p>{t('paymentTable.empty')}</p>}
      {orders.map((row) => {
        const {
          order: o,
          title,
          refundPending,
          printStatus,
          printTicketId,
          generationStatus,
          walletReleaseCents,
        } = row;
        const p = payments.find((p) => p.id === o.paymentOrderId);
        const resume = `/${locale}/payment-return?directOrderId=${o.id}&request=${o.requestKey}`;
        const isPrint = o.product === 'print' && o.actionId;
        const printTicketPending = o.status === 'consumed' && printStatus === 'awaiting_ticket';
        const dispatchPending = o.status === 'consumed' && generationStatus === 'pending';
        const generationInProgress =
          o.status === 'consumed' &&
          (generationStatus === 'queued' || generationStatus === 'running');
        const needsResume = dispatchPending || printTicketPending;
        const isPdf =
          o.product === 'self_print' &&
          o.targetId &&
          o.status === 'consumed' &&
          generationStatus === 'completed' &&
          !o.refundedCents;
        const pack =
          o.product === 'text_edits' || o.product === 'image_edits'
            ? DIRECT_EDIT_PACK_UNITS[o.product]
            : 0;
        const isPaid = Boolean(
          o.capturedAt &&
          (o.stripeCents > 0 || needsResume || generationInProgress) &&
          ['consumed', 'ready'].includes(o.status),
        );
        const walletReturnedCents =
          o.balanceConvertedCents + (o.status === 'expired' ? 0 : (walletReleaseCents ?? 0));
        const method = ['mb_way', 'mbway'].includes(p?.paymentMethodType ?? '')
          ? 'MB WAY'
          : p?.paymentMethodType === 'card'
            ? d('card')
            : d('external');
        return (
          <article className={card} key={o.id}>
            <div className="flex flex-wrap justify-between items-baseline gap-2">
              <h3 className="font-semibold">
                {name(o.product)}
                {o.options && 'format' in o.options && (
                  <>
                    {' '}
                    · {o.options.copies} × {d(`pricing.${o.options.format}`)}
                  </>
                )}
                {o.options && 'packs' in o.options && pack > 0 && <> · {o.options.packs * pack}</>}
              </h3>
              <strong className="whitespace-nowrap">{o.isFree ? c.gift : eur(o.priceCents)}</strong>
            </div>
            {title && <p>{title}</p>}
            <p className="text-sm">
              {date(o.createdAt)} ·{' '}
              {refundPending ? d('refundPending') : isPaid ? d('paid') : c[o.status]}
            </p>
            {printTicketPending && !refundPending && <p>{d('printTicketPending')}</p>}
            {dispatchPending && !refundPending && <p>{recovery('dispatchReady')}</p>}
            {generationInProgress && !refundPending && <p>{d('processing')}</p>}
            <dl className="space-y-1 text-sm">
              {o.walletCents > 0 && (
                <div className="flex justify-between gap-2">
                  <dt>
                    {o.status === 'expired'
                      ? d('releaseEntry')
                      : o.status === 'pending_payment'
                        ? c.reserved
                        : d('balanceApplied')}
                  </dt>
                  <dd>{eur(o.walletCents)}</dd>
                </div>
              )}
              {o.stripeCents > 0 && o.status !== 'expired' && (
                <div className="flex justify-between gap-2">
                  <dt>{o.status === 'pending_payment' ? d('dueToday') : method}</dt>
                  <dd>{eur(o.stripeCents)}</dd>
                </div>
              )}
              {o.refundedCents > 0 && (
                <div className="flex justify-between gap-2">
                  <dt>{c.refunded}</dt>
                  <dd>{eur(o.refundedCents)}</dd>
                </div>
              )}
              {walletReturnedCents > 0 && (
                <div className="flex justify-between gap-2">
                  <dt>{d('credited')}</dt>
                  <dd>{eur(walletReturnedCents)}</dd>
                </div>
              )}
            </dl>
            {invoice(p)}
            <div className="flex flex-wrap gap-3 text-sm">
              {isPrint && o.actionId && printTicketId && printStatus !== 'awaiting_ticket' && (
                <a className="link link-primary" href={printOrderPath(locale, o.actionId)}>
                  {d('viewOrder')}
                </a>
              )}
              {isPdf && !refundPending && (
                <a className="link link-primary" href={resume}>
                  {d('viewFiles')}
                </a>
              )}
              {!refundPending &&
                (['pending_payment', 'ready'].includes(o.status) ||
                  needsResume ||
                  (o.status === 'consumed' && !isPrint && !isPdf)) && (
                  <a className="link link-primary" href={resume}>
                    {o.status === 'consumed' && !needsResume ? d('viewPurchase') : d('resumeOrder')}
                  </a>
                )}
              {!refundPending &&
                o.stripeCents > o.refundedCents &&
                ['consumed', 'ready'].includes(o.status) && (
                  <a
                    className="link"
                    href={
                      'mailto:support@mythoria.pt?subject=' +
                      encodeURIComponent(c.request + ' ' + o.id)
                    }
                  >
                    {c.request}
                  </a>
                )}
            </div>
            {!refundPending &&
              o.restoredAt &&
              o.status === 'ready' &&
              o.stripeCents > o.refundedCents && (
                <DirectRefundChoice
                  id={o.id}
                  restoredAt={o.restoredAt.toISOString()}
                  expectedCents={o.stripeCents - o.refundedCents}
                />
              )}
          </article>
        );
      })}
      {payments
        .filter((p) => !matched.has(p.id))
        .map((p) => (
          <article key={p.id} className={card}>
            <h3 className="flex flex-wrap justify-between gap-2">
              {d('legacyPayment')}
              <strong>
                {new Intl.NumberFormat(locale, { style: 'currency', currency: p.currency }).format(
                  p.amount / 100,
                )}
              </strong>
            </h3>
            <p>
              {date(new Date(p.createdAt))} · {paymentStatus(p)}
            </p>
            {invoice(p)}
          </article>
        ))}
      <section>
        <h2 className="text-xl font-semibold">{c.activity}</h2>
        {!ledger.length && <p className="py-2">{d('emptyEntries')}</p>}
        {ledger.map(({ entry: l, product, after, status }) => (
          <div key={l.entryId} className="border-b border-base-300 py-3">
            <div className="flex flex-wrap justify-between gap-2">
              <span>
                {l.kind === 'reserve' && (status === 'consumed' || status === 'refunded')
                  ? d('balanceApplied')
                  : movements[l.kind]}
                {product && <> · {name(product)}</>}
              </span>
              <strong className="whitespace-nowrap">
                {l.amountCents > 0 ? '+' : ''}
                {eur(l.amountCents)}
              </strong>
            </div>
            <div className="text-sm">
              {date(l.createdAt)} · {d('balanceAfter')} {eur(after)}
            </div>
          </div>
        ))}
      </section>
    </main>
  );
}
