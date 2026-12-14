'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { DIRECT_EDIT_PACK_UNITS, type DirectPackProduct } from '@/lib/direct-payments/catalog';
import { CheckoutPrice, DirectPrice } from './DirectPrice';
import { directBalance, type DirectBalance } from './checkout-client';
import { useDirectCheckout } from './useDirectCheckout';

export function useEditPurchase(active: boolean, product: DirectPackProduct, units: number) {
  const [balance, setBalance] = useState<DirectBalance>();
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);

  const refresh = () => {
    setBalance(undefined);
    setError(false);
    setRevision((value) => value + 1);
  };

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void directBalance(controller.signal)
      .then(setBalance)
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [active, revision]);

  const free = product === 'image_edits' ? balance?.freeImageEdits : balance?.freeTextEdits;
  const purchased =
    product === 'image_edits' ? balance?.purchasedImageEdits : balance?.purchasedTextEdits;
  const available = (free ?? 0) + (purchased ?? 0);
  const packs = Math.max(0, Math.ceil((units - available) / DIRECT_EDIT_PACK_UNITS[product]));
  const checkout = useDirectCheckout(
    active && balance && packs > 0 ? { product, options: { packs } } : null,
  );
  return {
    balance,
    error,
    refresh,
    units,
    available,
    product,
    packs,
    checkout,
    ready: Boolean(balance && units > 0 && (packs === 0 || checkout.quote) && !checkout.busy),
  };
}

export function DirectEditPrice({ offer }: { offer: ReturnType<typeof useEditPurchase> }) {
  const t = useTranslations('DirectPayments');
  if (offer.error) {
    return (
      <div>
        <p role="alert">{t('quoteError')}</p>
        <button type="button" className="btn btn-outline btn-sm" onClick={offer.refresh}>
          {t('retry')}
        </button>
      </div>
    );
  }
  if (!offer.balance || offer.units === 0) return <p role="status">{t('loadingPrice')}</p>;

  return (
    <div className="space-y-2">
      <p className="text-sm">
        {t(offer.product === 'image_edits' ? 'imageEditsUse' : 'textEditsUse', {
          count: offer.units,
          available: offer.available,
        })}
      </p>
      {offer.packs > 0 ? (
        <>
          <p className="text-sm">
            {t(offer.product === 'image_edits' ? 'addImageEdits' : 'addTextEdits', {
              count: offer.packs * DIRECT_EDIT_PACK_UNITS[offer.product],
            })}
          </p>
          <CheckoutPrice {...offer.checkout} />
        </>
      ) : (
        <DirectPrice
          quote={{
            priceCents: 0,
            walletCents: 0,
            stripeCents: 0,
            balanceCents: offer.balance.balanceCents,
            isFree: false,
          }}
        />
      )}
    </div>
  );
}
