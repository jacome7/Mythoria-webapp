'use client';

import { useAuth } from '@clerk/nextjs';
import { ArrowLeft, ArrowUpRight, FileText } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { buildAuthEntryPath } from '@/lib/auth-return';
import {
  printOrderPath,
  printOrdersPath,
  printReviewPath,
  type PrintReviewLink,
} from '@/lib/print/order-links';
import type {
  PurchaserPrintOrder as Detail,
  PurchaserPrintOrderSummary as Summary,
} from '@/lib/print/purchaser-orders';
import { formatDate } from '@/utils/date';
import PrintOrderTiming from './PrintOrderTiming';
import PrintProofReviewActions from './PrintProofReviewActions';

type OrderPayload = { orders: Summary[] } | { order: Detail };

type Result =
  { kind: 'ready'; data: OrderPayload } | { kind: 'unauthorized' | 'unavailable' | 'error' };

function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} prefetch={false} className="btn btn-ghost w-fit gap-2 -ms-3">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {children}
    </Link>
  );
}

function OrderStatus({ status }: { status: Summary['status'] }) {
  const t = useTranslations('PrintOrder.orders');
  return (
    <span className="badge badge-outline h-auto max-w-full py-1">{t(`status.${status}`)}</span>
  );
}

function formatEuros(locale: string, cents: number) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100);
}

function OrderPayment({ payment }: { payment: NonNullable<Summary['payment']> }) {
  const locale = useLocale();
  const t = useTranslations('PrintOrder.orders');
  return 'cents' in payment
    ? formatEuros(locale, payment.cents)
    : t('payment.credits', { count: payment.credits });
}

function OrderList({ orders }: { orders: Summary[] }) {
  const locale = useLocale();
  const deliveryLabel = useTranslations('PrintOrder.delivery');
  const t = useTranslations('PrintOrder.orders');

  return orders.length ? (
    <ul className="grid gap-3 md:grid-cols-2">
      {orders.map((order) => (
        <li key={order.id}>
          <Link
            href={printOrderPath(locale, order.id)}
            prefetch={false}
            className="flex h-full flex-col gap-3 rounded-box border border-base-300 bg-base-100 p-4 hover:border-primary focus-visible:outline-primary sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-base-content/75">
                {t('reference')}{' '}
                <span className="font-mono font-semibold">{order.orderNumber}</span>
              </span>
              <OrderStatus status={order.status} />
            </div>
            <h2 className="flex items-start justify-between gap-3 text-lg font-semibold wrap-anywhere">
              {order.title || t('untitled')}
              <ArrowUpRight className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
            </h2>
            <div className="flex flex-wrap justify-between gap-2 text-sm text-base-content/75">
              <span>{t(`product.${order.product}`)}</span>
              {order.deliveryPriority === 'faster' && <span>{deliveryLabel('faster')}</span>}
              {order.payment && (
                <span>
                  {t('payment.total')} <OrderPayment payment={order.payment} />
                </span>
              )}
              <time dateTime={order.requestedAt}>
                {formatDate(order.requestedAt, { locale, dateStyle: 'medium' })}
              </time>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  ) : (
    <p className="rounded-box border border-base-300 bg-base-100 p-5">{t('empty')}</p>
  );
}

function DetailCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 rounded-box border border-base-300 bg-base-100 p-4 sm:p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function OrderSupport({ order, onChanged }: { order: Detail; onChanged: () => void }) {
  const t = useTranslations('PrintOrder.orders');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const supportLink = (subject: 'support.subject' | 'support.addressSubject') =>
    `mailto:support@mythoria.pt?subject=${encodeURIComponent(t(subject, { reference: order.orderNumber }))}`;

  async function sendRequest() {
    setSending(true);
    setFailed(false);
    try {
      const response = await fetch(`/api/print-orders/${order.id}/request-cancellation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      if (!response.ok) throw new Error('cancellation_request_failed');
      setSent(true);
      setConfirming(false);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
      onChanged();
    }
  }

  return (
    <DetailCard title={t('support.title')}>
      <div className="flex flex-wrap gap-2">
        <a className="btn btn-outline" href={supportLink('support.subject')}>
          {t('support.contact')}
        </a>
        {order.canRequestCancellation && !sent && (
          <>
            <a className="btn btn-outline" href={supportLink('support.addressSubject')}>
              {t('support.address')}
            </a>
            {!confirming && (
              <button type="button" className="btn btn-outline" onClick={() => setConfirming(true)}>
                {t('support.requestCancellation')}
              </button>
            )}
          </>
        )}
      </div>
      {confirming && order.canRequestCancellation && (
        <div className="space-y-2 border-t border-base-300 pt-3">
          <p>{t('support.confirmMessage')}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary"
              disabled={sending}
              onClick={sendRequest}
            >
              {t('support.sendRequest')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={sending}
              onClick={() => setConfirming(false)}
            >
              {t('support.goBack')}
            </button>
          </div>
        </div>
      )}
      {sent && order.status !== 'cancellation_requested' && order.status !== 'cancelled' && (
        <p role="status">{t('support.requestSent')}</p>
      )}
      {failed && <p role="alert">{t('support.requestFailed')}</p>}
    </DetailCard>
  );
}

function OrderDetail({
  order,
  reviewLink,
  onChanged,
}: {
  order: Detail;
  reviewLink?: PrintReviewLink;
  onChanged: () => void;
}) {
  const locale = useLocale();
  const t = useTranslations('PrintOrder.orders');
  const tTiming = useTranslations('PrintOrder.timing');
  const deliveryLabel = useTranslations('PrintOrder.delivery');
  const { delivery, proof, tracking } = order;
  const refund = order.refund;
  const country = delivery?.countryCode;
  const countryName = country
    ? new Intl.DisplayNames([locale], { type: 'region' }).of(country)
    : '';
  const proofQuery = new URLSearchParams({ locale }).toString();

  return (
    <>
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <span>
            {t('reference')} <span className="font-mono font-semibold">{order.orderNumber}</span>
          </span>
          <OrderStatus status={order.status} />
        </div>
        <h1 className="text-3xl font-bold wrap-anywhere">{order.title || t('untitled')}</h1>
      </header>

      {order.status !== 'cancelled' && (
        <DetailCard title={tTiming('title')}>
          <PrintOrderTiming order={order} />
        </DetailCard>
      )}
      {refund &&
        (refund.creditsReturned > 0 ||
          refund.walletCentsReturned > 0 ||
          refund.externalCentsReturned > 0 ||
          refund.externalStatus) && (
          <DetailCard title={t('payment.refund')}>
            {refund.creditsReturned > 0 && (
              <p>{t('payment.creditsReturned', { count: refund.creditsReturned })}</p>
            )}
            {refund.walletCentsReturned > 0 && (
              <p>
                {t('payment.walletReturned', {
                  amount: formatEuros(locale, refund.walletCentsReturned),
                })}
              </p>
            )}
            {refund.externalCentsReturned > 0 && (
              <p>
                {t('payment.externalReturned', {
                  amount: formatEuros(locale, refund.externalCentsReturned),
                })}
              </p>
            )}
            {refund.externalStatus && <p>{t(`payment.${refund.externalStatus}`)}</p>}
          </DetailCard>
        )}

      {order.status !== 'cancelled' && (
        <DetailCard title={t('proof')}>
          {proof ? (
            <>
              <p>{t('proofVersion', { version: proof.version })}</p>
              {proof.addedBlankPages > 0 && (
                <p>{t('proofBlankPages', { count: proof.addedBlankPages })}</p>
              )}
              {order.reviewDeadline &&
                order.reviewStatus === 'awaiting_response' &&
                order.status === 'proof_ready' && (
                  <p>
                    {t('reviewDeadline', {
                      deadline: formatDate(order.reviewDeadline, {
                        locale,
                        dateStyle: 'medium',
                        timeStyle: 'long',
                      }),
                    })}
                  </p>
                )}
              <div className="flex flex-wrap gap-2">
                <a
                  className="btn btn-outline"
                  href={`${proof.interiorUrl}?${proofQuery}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <FileText className="h-4 w-4" aria-hidden="true" />
                  {t('openInterior')}
                </a>
                <a
                  className="btn btn-outline"
                  href={`${proof.coverUrl}?${proofQuery}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <FileText className="h-4 w-4" aria-hidden="true" />
                  {t('openCover')}
                </a>
              </div>
            </>
          ) : (
            <p>{t('proofUnavailable')}</p>
          )}
          {(proof || reviewLink) && (
            <PrintProofReviewActions
              key={reviewLink ? `${reviewLink.action}:${reviewLink.version}` : 'current'}
              order={order}
              reviewLink={reviewLink}
              onChanged={onChanged}
            />
          )}
        </DetailCard>
      )}

      <div className="grid items-start gap-4 md:grid-cols-2">
        <DetailCard title={t('orderDetails')}>
          <dl className="grid grid-cols-2 gap-3">
            <div>
              <dt className="text-sm text-base-content/75">{t('format')}</dt>
              <dd>{t(`product.${order.product}`)}</dd>
            </div>
            <div>
              <dt className="text-sm text-base-content/75">{t('binding')}</dt>
              <dd>{t(`bindings.${order.binding}`)}</dd>
            </div>
            <div>
              <dt className="text-sm text-base-content/75">{t('copies')}</dt>
              <dd>{order.copies}</dd>
            </div>
            {order.payment && (
              <div>
                <dt className="text-sm text-base-content/75">{t('payment.total')}</dt>
                <dd>
                  <OrderPayment payment={order.payment} />
                </dd>
              </div>
            )}
            <div>
              <dt className="text-sm text-base-content/75">{deliveryLabel('title')}</dt>
              <dd>
                {deliveryLabel(order.deliveryPriority ?? 'normal')}
                {order.fasterDeliveryCents
                  ? ' (+' + formatEuros(locale, order.fasterDeliveryCents) + ')'
                  : order.fasterDeliveryCredits > 0 &&
                    ` (${deliveryLabel('extraCredits', { count: order.fasterDeliveryCredits })})`}
              </dd>
            </div>
            <div>
              <dt className="text-sm text-base-content/75">{t('orderedOn')}</dt>
              <dd>
                <time dateTime={order.requestedAt}>
                  {formatDate(order.requestedAt, { locale, dateStyle: 'medium' })}
                </time>
              </dd>
            </div>
          </dl>
        </DetailCard>

        <DetailCard title={t('delivery')}>
          {delivery ? (
            <address className="not-italic wrap-anywhere">
              <p className="font-medium">{delivery.name}</p>
              <p>{delivery.street1}</p>
              {delivery.street2 && <p>{delivery.street2}</p>}
              <p>
                {[delivery.postcode, delivery.city, delivery.stateCode].filter(Boolean).join(' ')}
              </p>
              {countryName && <p>{countryName}</p>}
            </address>
          ) : (
            <p>{t('deliveryUnavailable')}</p>
          )}
        </DetailCard>
      </div>
      <OrderSupport order={order} onChanged={onChanged} />

      {tracking.length > 0 && (
        <DetailCard title={t('tracking')}>
          <ul className="space-y-3">
            {tracking.map(({ carrier, number, url }) => (
              <li
                key={url ?? JSON.stringify([carrier, number])}
                className="flex flex-wrap items-center gap-2"
              >
                {carrier && <span>{carrier}</span>}
                {number && (
                  <span className="font-mono wrap-anywhere">
                    <span className="sr-only">{t('trackingNumber')} </span>
                    {number}
                  </span>
                )}
                {url && (
                  <a
                    className="btn btn-outline btn-sm"
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={[t('trackShipment'), carrier, number].filter(Boolean).join(' ')}
                  >
                    {t('trackShipment')}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </DetailCard>
      )}
    </>
  );
}

function OrdersContent({
  orderId,
  returnPath,
  reviewLink,
}: {
  orderId?: string;
  returnPath: string;
  reviewLink?: PrintReviewLink;
}) {
  const t = useTranslations('PrintOrder.orders');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const endpoint = orderId ? `/api/print-orders/${orderId}` : '/api/print-orders';
    const fail = () => setResult((previous) => previous ?? { kind: 'error' });
    let loading = false;

    async function load() {
      if (loading) return;
      loading = true;
      try {
        const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          setResult({ kind: 'unauthorized' });
        } else if (response.status === 404) {
          setResult({ kind: 'unavailable' });
        } else if (response.ok) {
          const data: OrderPayload = await response.json();
          if (!controller.signal.aborted) setResult({ kind: 'ready', data });
        } else {
          fail();
        }
      } catch {
        if (!controller.signal.aborted) fail();
      } finally {
        loading = false;
      }
    }

    void load();
    const timer = orderId
      ? window.setInterval(() => {
          if (document.visibilityState === 'visible') void load();
        }, 60_000)
      : undefined;
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [orderId, attempt]);

  if (!result) return <p role="status">{t('loading')}</p>;
  if (result.kind === 'unauthorized') return <SignInLink returnPath={returnPath} />;
  if (result.kind === 'unavailable') {
    return (
      <>
        <h1 className="text-3xl font-bold">{t('unavailableTitle')}</h1>
        <p>{t('unavailableMessage')}</p>
      </>
    );
  }
  if (result.kind === 'ready') {
    return 'order' in result.data ? (
      <OrderDetail
        order={result.data.order}
        reviewLink={reviewLink}
        onChanged={() => setAttempt((value) => value + 1)}
      />
    ) : (
      <OrderList orders={result.data.orders} />
    );
  }

  return (
    <>
      <p role="alert">{t('loadError')}</p>
      <button
        className="btn btn-outline"
        type="button"
        onClick={() => {
          setResult(null);
          setAttempt((value) => value + 1);
        }}
      >
        {t('retry')}
      </button>
    </>
  );
}

function SignInLink({ returnPath }: { returnPath: string }) {
  const locale = useLocale();
  const t = useTranslations('Auth');
  return (
    <Link
      href={`${buildAuthEntryPath(locale, 'sign-in', returnPath)}&auth_mode=sign-in`}
      className="btn btn-primary"
    >
      {t('signIn')}
    </Link>
  );
}

export default function PurchaserPrintOrders({
  orderId,
  proofUnavailable = false,
  reviewLink,
}: {
  orderId?: string;
  proofUnavailable?: boolean;
  reviewLink?: PrintReviewLink;
}) {
  const { isLoaded, userId } = useAuth();
  const t = useTranslations('PrintOrder');
  const locale = useLocale();
  const returnPath = orderId
    ? reviewLink
      ? printReviewPath(locale, orderId, reviewLink)
      : printOrderPath(locale, orderId, proofUnavailable)
    : printOrdersPath(locale);

  return (
    <main className="mx-auto max-w-4xl space-y-5 px-4 py-8 sm:px-6 sm:py-12">
      {orderId ? (
        <BackLink href={printOrdersPath(locale)}>{t('orders.title')}</BackLink>
      ) : (
        <>
          <BackLink href={`/${locale}/my-stories`}>{t('backToStories')}</BackLink>
          <h1 className="text-3xl font-bold">{t('orders.title')}</h1>
        </>
      )}
      {proofUnavailable && (
        <p className="alert alert-warning" role="status">
          {t('orders.proofLinkUnavailable')}
        </p>
      )}
      {isLoaded ? (
        userId ? (
          <OrdersContent
            key={`${userId}:${orderId ?? ''}`}
            orderId={orderId}
            returnPath={returnPath}
            reviewLink={reviewLink}
          />
        ) : (
          <SignInLink returnPath={returnPath} />
        )
      ) : (
        <p role="status">{t('orders.loading')}</p>
      )}
    </main>
  );
}
