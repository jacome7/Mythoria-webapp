'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { PurchaserPrintOrder } from '@/lib/print/purchaser-orders';

export type CheckoutPrintTiming = {
  usesLulu: boolean;
  automaticLuluRelease?: boolean;
  christmasDeliveryBy?: string;
};

type Props = { timing?: CheckoutPrintTiming; order?: PurchaserPrintOrder };

export default function PrintOrderTiming({ timing, order }: Props) {
  const t = useTranslations('PrintOrder.timing');
  const tGifts = useTranslations('HomePage.christmasGifts');
  const locale = useLocale();
  const status = order?.status;
  const christmasDeliveryBy = order?.christmasDeliveryBy ?? timing?.christmasDeliveryBy;
  const usesLulu = order?.usesLulu ?? timing?.usesLulu;
  const review = order?.reviewStatus;
  const automatic = order
    ? order.releasePlan === 'automatic'
    : Boolean(usesLulu && timing?.automaticLuluRelease);
  const productionComplete = status === 'packing' || status === 'shipped' || status === 'delivered';
  const withPrinter =
    status === 'sent_to_printer' || status === 'in_printing' || productionComplete;
  const reviewCopy =
    review && (review !== 'staff_review' || order?.proof)
      ? t(`reviewStatus.${review}`)
      : t('reviewPending');
  const releaseCopy = automatic
    ? t(review === 'approved' || review === 'window_ended' ? 'automaticQueued' : 'automaticRelease')
    : t(order && !order.releasePlan ? 'preparingOrder' : 'teamRelease');

  const arrival = order?.estimatedArrival;
  const arrivalRange =
    arrival && arrival.earliest <= arrival.latest
      ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).formatRange(
          new Date(arrival.earliest),
          new Date(arrival.latest),
        )
      : null;

  if (status === 'on_hold') {
    return (
      <p className="text-sm">{t(review === 'objection' ? 'reviewStatus.objection' : 'onHold')}</p>
    );
  }
  if (status === 'cancellation_requested') {
    return <p className="text-sm">{t('cancellationRequested')}</p>;
  }

  return (
    <dl className="space-y-3 text-sm">
      {!withPrinter && (
        <div>
          <dt className="font-semibold">{t('review')}</dt>
          <dd>
            {reviewCopy} {review !== 'objection' && releaseCopy}
          </dd>
        </div>
      )}
      <div>
        <dt className="font-semibold">{t('production')}</dt>
        <dd>
          {productionComplete
            ? t('productionComplete')
            : usesLulu
              ? t('productionLulu')
              : t('productionPending')}
        </dd>
      </div>
      <div>
        <dt className="font-semibold">{t('shipping')}</dt>
        <dd>
          {christmasDeliveryBy && status !== 'cancelled' && status !== 'delivered' && (
            <p className="font-medium">{tGifts('confirmedDelivery')}</p>
          )}
          {status === 'delivered'
            ? t('delivered')
            : arrivalRange
              ? t('arrivalEstimate', { range: arrivalRange })
              : status === 'shipped'
                ? t('shippingInTransit')
                : !christmasDeliveryBy && t('shippingPending')}
        </dd>
      </div>
    </dl>
  );
}
