'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import ReferralCustomer from '@/components/referrals/ReferralCustomer';
import { AlertTriangle, CheckCircle, ShoppingCart } from 'lucide-react';
import { Show } from '@clerk/nextjs';
import Link from 'next/link';
import { useDirectPayments } from '@/components/direct-payments/DirectPaymentsProvider';
import { buildAuthEntryPath } from '@/lib/auth-return';
import { getSelectedCreditPackageId } from '@/lib/credit-package-selection';

import { useSearchParams } from 'next/navigation';
import CartView from '@/components/CartView';
import PaymentSelector from '@/components/PaymentSelector';
import PromotionCodeRedeemer from '@/components/PromotionCodeRedeemer';
import ScrollFadeIn from '@/components/ScrollFadeIn';
import { useCart } from '@/hooks/useCart';
import { getGoogleAnalyticsContext, trackCommerce } from '@/lib/analytics';
import { captureAnalyticsAttribution } from '@/lib/analytics/receipt-client';
import { getStoredConsent, ensureConsentChoice } from '@/lib/consent';
import {
  conversions,
  type CreditPackageConversionInput,
  type OpenAiContentItem,
} from '@/lib/openai-ads/events';
import { isOpenAiPixelEnabled, trackOpenAiAdsEvent } from '@/lib/openai-ads/pixel';
import type { GA4CheckoutPayload, GA4EcommerceItem } from '@/lib/analytics/ecommerce';
import type { CreditPackage } from '@/types/cart';

const getIconComponent = (iconName: string) => {
  switch (iconName) {
    case 'FaShoppingCart':
    default:
      return <ShoppingCart />;
  }
};

const toAnalyticsItem = (pkg: CreditPackage, quantity: number): GA4EcommerceItem => ({
  item_id: `credit_package_${pkg.key || pkg.id}`,
  item_name: `${pkg.credits} Mythoria Credits`,
  item_brand: 'Mythoria',
  item_category: 'Credits',
  item_variant: pkg.key || String(pkg.id),
  price: pkg.price,
  quantity,
});

const toOpenAiContentItem = (pkg: CreditPackage): OpenAiContentItem => ({
  id: pkg.key || String(pkg.id),
  name: `${pkg.credits} Mythoria Credits`,
  content_type: 'product',
  quantity: 1,
  amount: Math.round(pkg.price * 100),
  currency: 'EUR',
});

interface CreditOrderResponse {
  orderId?: unknown;
  amount?: unknown;
  currency?: unknown;
  credits?: unknown;
  ecommerce?: { items?: GA4EcommerceItem[] } | null;
  /** Session API only: the exact `order_created` input the server enqueued for this order. */
  adConversion?: unknown;
}

/** Builds the OpenAI Ads order input from a checkout/session API response (amount in cents). */
const toCreditPackageConversion = (
  data: CreditOrderResponse,
): CreditPackageConversionInput | null => {
  if (typeof data.orderId !== 'string' || !data.orderId) return null;
  if (typeof data.amount !== 'number' || !Number.isFinite(data.amount)) return null;
  const credits = typeof data.credits === 'number' ? data.credits : 0;
  const items = Array.isArray(data.ecommerce?.items) ? data.ecommerce.items : [];
  const single = items.length === 1 ? items[0] : undefined;
  return {
    orderId: data.orderId,
    amountCents: Math.max(0, Math.round(data.amount)),
    currency: typeof data.currency === 'string' && data.currency ? data.currency : 'EUR',
    packageKey: single?.item_variant || single?.item_id || 'credit_bundle',
    packageName: single?.item_name || `${credits} Mythoria Credits`,
    credits,
  };
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

/** The server-built `order_created` input, when the session API returned a well-formed one. */
const serverOrderConversion = (data: CreditOrderResponse): CreditPackageConversionInput | null => {
  const input = data.adConversion as Partial<CreditPackageConversionInput> | null | undefined;
  if (!input || typeof input !== 'object') return null;
  if (!isNonEmptyString(input.orderId) || input.orderId !== data.orderId) return null;
  if (typeof input.amountCents !== 'number' || !Number.isFinite(input.amountCents)) return null;
  if (!isNonEmptyString(input.currency) || !isNonEmptyString(input.packageKey)) return null;
  if (!isNonEmptyString(input.packageName)) return null;
  return {
    orderId: input.orderId,
    amountCents: input.amountCents,
    currency: input.currency,
    packageKey: input.packageKey,
    packageName: input.packageName,
    credits: typeof input.credits === 'number' ? input.credits : 0,
  };
};

/**
 * Fires `order_created` once per order and browser session (the server deduplicates too). The
 * guard is only set while the Pixel can send, so consent granted later still gets the event.
 */
const trackOpenAiOrderCreated = (data: CreditOrderResponse) => {
  // Prefer the server's input so the Pixel and Conversions API report the same value.
  const input = serverOrderConversion(data) ?? toCreditPackageConversion(data);
  if (!input || !isOpenAiPixelEnabled()) return;
  const guardKey = `mythoria_oaiq_order_${input.orderId}`;
  try {
    if (window.sessionStorage.getItem(guardKey)) return;
    window.sessionStorage.setItem(guardKey, '1');
  } catch {
    // Storage unavailable: fall through, OpenAI deduplicates on the deterministic event id.
  }
  trackOpenAiAdsEvent(conversions.orderCreated(input));
};

function BuyCreditsContent() {
  const searchParams = useSearchParams();
  const tBuyCreditsPage = useTranslations('BuyCreditsPage');
  const tPricingPage = useTranslations('PricingPage');
  const tMyStoriesPage = useTranslations('MyStoriesPage');
  const tVoucher = useTranslations('Voucher');
  const locale = useLocale();
  const [isMounted, setIsMounted] = useState(false);
  const [isCreatingOrder, setIsCreatingOrder] = useState(false);
  const [paymentStatus, setPaymentStatus] = useState<'idle' | 'processing' | 'success' | 'error'>(
    'idle',
  );
  const [paymentMessage, setPaymentMessage] = useState('');
  const [creditPackages, setCreditPackages] = useState<CreditPackage[]>([]);
  const [packagesLoading, setPackagesLoading] = useState(true);
  const [packagesError, setPackagesError] = useState<string | null>(null);
  const selectedPackageId = getSelectedCreditPackageId(
    searchParams?.get('package') ?? null,
    creditPackages,
  );
  const { cart, addToCart, updateQuantity, removeFromCart, clearCart } = useCart(
    packagesLoading || packagesError ? undefined : selectedPackageId,
  );
  const purchaseReturnPath = `/${locale}/buy-credits${selectedPackageId !== null ? `?package=${selectedPackageId}` : ''}`;
  const cartItemsRef = useRef<HTMLDivElement>(null);
  const hasProcessedPayment = useRef(false);
  const checkoutAttempt = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => {
    setIsMounted(true);

    return () => {
      hasProcessedPayment.current = false;
    };
  }, []);

  const getPackageById = (id: number) => {
    return creditPackages.find((pkg) => pkg.id === id);
  };

  const calculateSubtotal = () => {
    return cart.reduce((sum, item) => {
      const pkg = getPackageById(item.packageId);
      if (!pkg) return sum;
      return sum + (pkg.price / 1.06) * item.quantity;
    }, 0);
  };

  const calculateVAT = (subtotal: number) => subtotal * 0.06;

  const subtotal = calculateSubtotal();
  const vatAmount = calculateVAT(subtotal);
  const total = subtotal + vatAmount;

  useEffect(() => {
    if (!isMounted) return;

    const paymentStatusParam = searchParams?.get('payment') ?? null;

    if (paymentStatusParam === 'stripe_success') {
      const sessionId = searchParams?.get('session_id');
      if (!sessionId || hasProcessedPayment.current) {
        return;
      }

      hasProcessedPayment.current = true;
      setPaymentStatus('processing');
      setPaymentMessage(tBuyCreditsPage('payment.stripeFinalizing'));

      const finalizeStripeCheckout = async () => {
        for (let attempt = 0; attempt < 12; attempt += 1) {
          const response = await fetch(
            `/api/payments/stripe/session?sessionId=${encodeURIComponent(sessionId)}`,
            { cache: 'no-store' },
          );
          const data = await response.json();

          if (!response.ok) {
            throw new Error(data.error || tBuyCreditsPage('errors.paymentFailed'));
          }

          if (data.status === 'completed') {
            trackOpenAiOrderCreated(data);
            setPaymentStatus('success');
            setPaymentMessage(tBuyCreditsPage('payment.success'));
            clearCart();

            const newUrl = new URL(window.location.href);
            newUrl.searchParams.delete('payment');
            newUrl.searchParams.delete('session_id');
            window.history.replaceState({}, '', newUrl.toString());

            setTimeout(() => {
              hasProcessedPayment.current = false;
              // Intentional full page load so the refreshed credit balance is picked up everywhere.
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination
              window.location.href = `/${locale}/my-stories`;
            }, 3000);
            return;
          }

          if (['failed', 'cancelled', 'expired'].includes(data.status)) {
            throw new Error(tBuyCreditsPage('errors.paymentFailed'));
          }

          await new Promise((resolve) => setTimeout(resolve, 1500));
        }

        setPaymentMessage(tBuyCreditsPage('payment.stripePending'));
      };

      finalizeStripeCheckout().catch((error) => {
        console.error('Stripe checkout finalization failed:', error);
        hasProcessedPayment.current = false;
        setPaymentStatus('error');
        setPaymentMessage(
          error instanceof Error ? error.message : tBuyCreditsPage('errors.paymentFailed'),
        );
      });
    } else if (paymentStatusParam === 'cancel') {
      setPaymentStatus('idle');
      setPaymentMessage('');

      const newUrl = new URL(window.location.href);
      newUrl.searchParams.delete('payment');
      window.history.replaceState({}, '', newUrl.toString());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMounted, searchParams, tBuyCreditsPage, locale]);

  const fetchCreditPackages = useCallback(async () => {
    setPackagesLoading(true);
    setPackagesError(null);
    try {
      const response = await fetch('/api/pricing/credit-packages');
      if (!response.ok) {
        throw new Error('Failed to fetch credit packages');
      }
      const data = await response.json();
      const sortedPackages = data.packages.sort(
        (a: CreditPackage, b: CreditPackage) => a.price - b.price,
      );
      setCreditPackages(sortedPackages);
      trackCommerce.viewItemList({
        item_list_id: 'credit_packages',
        item_list_name: 'Mythoria credit packages',
        items: sortedPackages.map((pkg: CreditPackage) => toAnalyticsItem(pkg, 1)),
      });
      if (sortedPackages.length > 0) {
        trackOpenAiAdsEvent(conversions.contentsViewed(sortedPackages.map(toOpenAiContentItem)));
      }
    } catch (error) {
      console.error('Error fetching credit packages:', error);
      setPackagesError(tPricingPage('errors.loadingFailed'));
    } finally {
      setPackagesLoading(false);
    }
  }, [tPricingPage]);

  useEffect(() => {
    fetchCreditPackages();
  }, [fetchCreditPackages]);

  const scrollToCartItems = () => {
    if (window.innerWidth >= 1024) return;

    if (cartItemsRef.current) {
      const elementRect = cartItemsRef.current.getBoundingClientRect();
      const absoluteElementTop = elementRect.top + window.pageYOffset;

      window.scrollTo({
        top: absoluteElementTop - 20,
        behavior: 'smooth',
      });
    }
  };

  const handleAddToCart = (packageId: number) => {
    const pkg = getPackageById(packageId);
    if (pkg) {
      const item = toAnalyticsItem(pkg, 1);
      trackCommerce.selectItem({
        item_list_id: 'credit_packages',
        item_list_name: 'Mythoria credit packages',
        items: [item],
      });
      trackCommerce.addToCart({ currency: 'EUR', value: pkg.price, items: [item] });
      trackOpenAiAdsEvent(conversions.itemsAdded([toOpenAiContentItem(pkg)]));
    }
    addToCart(packageId);
    setTimeout(scrollToCartItems, 100);
  };

  const handleUpdateQuantity = (packageId: number, quantity: number) => {
    const current = cart.find((item) => item.packageId === packageId)?.quantity || 0;
    const pkg = getPackageById(packageId);
    if (pkg && quantity !== current) {
      const delta = Math.abs(quantity - current);
      const analytics = {
        currency: 'EUR',
        value: pkg.price * delta,
        items: [toAnalyticsItem(pkg, delta)],
      };
      if (quantity > current) trackCommerce.addToCart(analytics);
      else trackCommerce.removeFromCart(analytics);
    }
    updateQuantity(packageId, quantity);
  };

  const handleRemoveFromCart = (packageId: number) => {
    const current = cart.find((item) => item.packageId === packageId);
    const pkg = getPackageById(packageId);
    if (pkg && current) {
      trackCommerce.removeFromCart({
        currency: 'EUR',
        value: pkg.price * current.quantity,
        items: [toAnalyticsItem(pkg, current.quantity)],
      });
    }
    removeFromCart(packageId);
  };

  const handlePlaceOrder = async () => {
    if (cart.length === 0) {
      alert(tBuyCreditsPage('errors.emptyCart'));
      return;
    }

    setIsCreatingOrder(true);
    setPaymentStatus('processing');
    setPaymentMessage(tBuyCreditsPage('payment.stripeRedirecting'));

    try {
      await ensureConsentChoice();
      const creditPackages = cart.map((item) => ({
        packageId: item.packageId,
        quantity: item.quantity,
      }));
      const grant = getStoredConsent();
      const currentGrant = () =>
        grant?.state.analytics_storage === 'granted' &&
        getStoredConsent()?.timestamp === grant.timestamp;
      const context = await getGoogleAnalyticsContext({ forceRefresh: true, timeoutMs: 750 });
      // Refresh the HttpOnly receipt before the order snapshots the session.
      // Never make payment depend on the availability of analytics.
      const linked =
        context?.sessionId &&
        currentGrant() &&
        (await Promise.race([
          captureAnalyticsAttribution({ analyticsContext: context }).catch(() => false),
          new Promise<false>((resolve) => window.setTimeout(() => resolve(false), 750)),
        ]));
      const analyticsContext = linked && currentGrant() ? context : undefined;
      const attemptKey = JSON.stringify({ creditPackages, locale });
      if (checkoutAttempt.current?.key !== attemptKey)
        checkoutAttempt.current = { key: attemptKey, id: crypto.randomUUID() };
      if (!analyticsContext) {
        console.warn('[Analytics] Checkout is continuing without GA4 context');
      }

      const response = await fetch('/api/payments/stripe/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          checkoutAttemptId: checkoutAttempt.current.id,
          creditPackages,
          locale,
          analyticsContext,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        if (data.error === 'checkout_attempt_expired') checkoutAttempt.current = null;
        throw new Error(data.error || tBuyCreditsPage('errors.orderCreationFailed'));
      }

      if (!data.checkoutUrl) {
        throw new Error(tBuyCreditsPage('errors.orderCreationFailed'));
      }

      if (data.ecommerce && analyticsContext && currentGrant()) {
        trackCommerce.checkoutStarted(data.ecommerce as GA4CheckoutPayload);
      } else if (!data.ecommerce) {
        console.error('Stripe checkout did not include its ecommerce payload');
      }

      const checkoutConversion = toCreditPackageConversion(data);
      if (checkoutConversion && typeof data.adEventId === 'string' && data.adEventId) {
        trackOpenAiAdsEvent({
          ...conversions.checkoutStarted(checkoutConversion),
          eventId: data.adEventId,
        });
      }

      window.location.href = data.checkoutUrl;
    } catch (error) {
      console.error('Order creation failed:', error);
      setPaymentStatus('error');
      setPaymentMessage(
        error instanceof Error ? error.message : tBuyCreditsPage('errors.orderCreationFailed'),
      );
    } finally {
      setIsCreatingOrder(false);
    }
  };

  const resetPayment = () => {
    setPaymentStatus('idle');
    setPaymentMessage('');
  };

  return (
    <div className="min-h-screen bg-base-100 text-base-content">
      <div className="container mx-auto px-4 py-12">
        {!isMounted ? (
          <div className="text-center">
            <h1 className="text-4xl font-bold text-primary mb-4">
              {tBuyCreditsPage('header.title')}
            </h1>
            <div className="flex justify-center items-center min-h-96">
              <span className="loading loading-spinner loading-lg"></span>
            </div>
          </div>
        ) : (
          <>
            <Show when="signed-out">
              <div className="text-center space-y-6">
                <h1 className="text-4xl font-bold">{tBuyCreditsPage('header.title')}</h1>
                <p className="text-lg text-gray-600 max-w-2xl mx-auto">
                  {tMyStoriesPage('signedOut.needSignIn')}
                </p>
                {packagesLoading ? (
                  <span className="loading loading-spinner loading-lg" />
                ) : packagesError ? (
                  <div role="alert">
                    <p>{packagesError}</p>
                    <button type="button" className="btn btn-outline" onClick={fetchCreditPackages}>
                      {tBuyCreditsPage('actions.tryAgain')}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row gap-4 justify-center">
                    <Link
                      href={buildAuthEntryPath(locale, 'sign-in', purchaseReturnPath)}
                      className="btn btn-primary"
                    >
                      {tMyStoriesPage('signedOut.signIn')}
                    </Link>
                    <Link
                      href={buildAuthEntryPath(locale, 'sign-up', purchaseReturnPath)}
                      className="btn btn-outline"
                    >
                      {tMyStoriesPage('signedOut.createAccount')}
                    </Link>
                  </div>
                )}
              </div>
            </Show>

            <Show when="signed-in">
              <ScrollFadeIn>
                <header className="text-center mb-16">
                  <h1 className="text-5xl font-bold text-primary">
                    {tBuyCreditsPage('header.title')}
                  </h1>
                  <p className="text-xl mt-4 text-gray-700">{tBuyCreditsPage('header.subtitle')}</p>
                </header>
              </ScrollFadeIn>

              <ScrollFadeIn delay={100}>
                <section className="mb-16">
                  <h2 className="text-2xl font-bold mb-6">{tVoucher('sectionHeading')}</h2>
                  <p className="text-base opacity-80 mb-4 max-w-2xl">
                    {tVoucher('sectionSubheading')}
                  </p>
                  <div className="max-w-xl">
                    <ReferralCustomer compact />
                    <PromotionCodeRedeemer />
                  </div>
                </section>
              </ScrollFadeIn>

              <ScrollFadeIn delay={200}>
                <div className="grid lg:grid-cols-2 gap-12">
                  <div>
                    <h2 className="text-2xl font-bold mb-6">{tBuyCreditsPage('packages.title')}</h2>
                    {packagesLoading ? (
                      <div className="flex justify-center items-center py-12">
                        <span className="loading loading-spinner loading-lg"></span>
                      </div>
                    ) : packagesError ? (
                      <div className="alert alert-error">
                        <AlertTriangle />
                        <span>{packagesError}</span>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {creditPackages.map((pkg) => (
                          <div
                            key={pkg.id}
                            className={`card bg-base-200 shadow-lg border-2 ${
                              pkg.bestValue
                                ? 'border-accent'
                                : pkg.popular
                                  ? 'border-secondary'
                                  : 'border-transparent'
                            }`}
                          >
                            {pkg.bestValue && (
                              <div className="badge badge-accent absolute -top-3 -right-3 p-2">
                                {tBuyCreditsPage('badges.bestValue')}
                              </div>
                            )}
                            {pkg.popular && (
                              <div className="badge badge-secondary absolute -top-3 -right-3 p-2">
                                {tBuyCreditsPage('badges.popular')}
                              </div>
                            )}
                            <div className="card-body p-4 sm:p-8">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center space-x-2 sm:space-x-4">
                                  <div className="text-2xl sm:text-3xl text-primary">
                                    {getIconComponent(pkg.icon)}
                                  </div>
                                  <div>
                                    <h3 className="text-base sm:text-xl font-bold whitespace-nowrap">
                                      {pkg.credits} {tPricingPage('creditPackages.credits')}
                                    </h3>
                                    <p className="text-base sm:text-lg font-semibold text-primary">
                                      €{pkg.price.toFixed(2)}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  onClick={() => handleAddToCart(pkg.id)}
                                  className="btn btn-primary btn-sm sm:btn-md whitespace-nowrap"
                                >
                                  <span className="hidden sm:inline">
                                    {tBuyCreditsPage('packages.addToCart')}
                                  </span>
                                  <span className="sm:hidden">
                                    {tBuyCreditsPage('packages.addToCartShort')}
                                  </span>
                                </button>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <CartView
                      cart={cart}
                      creditPackages={creditPackages}
                      tBuyCreditsPage={tBuyCreditsPage}
                      tPricingPage={tPricingPage}
                      updateQuantity={handleUpdateQuantity}
                      removeFromCart={handleRemoveFromCart}
                      subtotal={subtotal}
                      vatAmount={vatAmount}
                      total={total}
                      cartItemsRef={cartItemsRef}
                    />

                    {paymentStatus !== 'idle' && (
                      <div
                        className={`mb-6 ${
                          paymentStatus === 'success'
                            ? 'alert alert-success'
                            : paymentStatus === 'error'
                              ? 'bg-error/10 border border-error/20 rounded-lg p-4'
                              : 'alert alert-info'
                        }`}
                      >
                        <div className="flex items-center space-x-2">
                          {paymentStatus === 'success' && <CheckCircle />}
                          {paymentStatus === 'error' && <AlertTriangle className="text-error" />}
                          {paymentStatus === 'processing' && (
                            <span className="loading loading-spinner loading-sm"></span>
                          )}
                          <span className={paymentStatus === 'error' ? 'text-error' : ''}>
                            {paymentMessage}
                          </span>
                        </div>
                        {paymentStatus === 'error' && (
                          <div className="flex flex-col sm:flex-row space-y-2 sm:space-y-0 sm:space-x-2 mt-3">
                            <button onClick={resetPayment} className="btn btn-sm btn-outline">
                              {tBuyCreditsPage('actions.tryAgain')}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {cart.length > 0 && paymentStatus !== 'success' && (
                      <div className="bg-base-200 rounded-lg p-6 mb-6">
                        <h3 className="text-lg font-bold mb-4">
                          {tBuyCreditsPage('payment.title')}
                        </h3>
                        <PaymentSelector t={tBuyCreditsPage} />
                      </div>
                    )}

                    {cart.length > 0 && paymentStatus !== 'success' && (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between px-1 font-semibold">
                          <span>{tBuyCreditsPage('summary.total')}</span>
                          <span className="text-primary">€{total.toFixed(2)}</span>
                        </div>
                        <button
                          disabled={isCreatingOrder}
                          onClick={handlePlaceOrder}
                          className="btn btn-primary btn-lg h-auto min-h-14 w-full whitespace-normal px-4 py-3 text-center leading-tight"
                        >
                          {isCreatingOrder ? (
                            <>
                              <span className="loading loading-spinner loading-sm"></span>
                              {tBuyCreditsPage('actions.creatingOrder')}
                            </>
                          ) : (
                            tBuyCreditsPage('actions.proceedToPayment')
                          )}
                        </button>
                      </div>
                    )}

                    <div className="mt-6 text-center">
                      <Link href={`/${locale}/pricing`} className="btn btn-outline">
                        {tBuyCreditsPage('actions.backToPricing')}
                      </Link>
                    </div>
                  </div>
                </div>
              </ScrollFadeIn>
            </Show>
          </>
        )}
      </div>
    </div>
  );
}

export default function BuyCreditsPage() {
  return (
    <Suspense fallback={<LoadingFallback />}>
      <BuyCreditsEntry />
    </Suspense>
  );
}

function BuyCreditsEntry() {
  const directPayments = useDirectPayments();
  const search = useSearchParams();
  const locale = useLocale();
  const t = useTranslations('DirectPayments');
  if (
    !directPayments ||
    (search?.get('payment') === 'stripe_success' && search.has('session_id'))
  ) {
    return <BuyCreditsContent />;
  }
  return (
    <div className="mx-auto my-12 max-w-xl space-y-4 rounded-2xl border border-base-300 p-6">
      <h1 className="text-2xl font-bold">{t('pricing.title')}</h1>
      <p>{t('pricing.subtitle')}</p>
      <Link href={`/${locale}/pricing`} className="btn btn-primary">
        {t('viewPrices')}
      </Link>
    </div>
  );
}

function LoadingFallback() {
  const tBuyCreditsPage = useTranslations('BuyCreditsPage');
  return <div>{tBuyCreditsPage('buyCredits')}</div>;
}
