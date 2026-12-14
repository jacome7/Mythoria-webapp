'use client';

import { useUser } from '@clerk/nextjs';
import ModalPortal from '@/components/ModalPortal';
import { useLocale, useTranslations } from 'next-intl';
import { CreditCard } from 'lucide-react';
import { useState, useEffect, useCallback, useId, type Dispatch, type SetStateAction } from 'react';
import type { PrintDeliveryPriority } from '@/lib/print/contracts';
import {
  luluAddressIssue,
  luluContactIssue,
  luluRequiresTaxId,
  luluShippingLimits,
} from '@/lib/print/lulu-shipping';
import { subdivisionOptions } from '@/lib/print/delivery-regions';
import PrintOrderTiming from '../PrintOrderTiming';
import { useDirectPayments } from '@/components/direct-payments/DirectPaymentsProvider';
import { CheckoutPrice } from '@/components/direct-payments/DirectPrice';
import { useDirectCheckout } from '@/components/direct-payments/useDirectCheckout';
import { CheckoutActionLabel } from '@/components/direct-payments/CheckoutActionLabel';
import { formatEuros } from '@/components/direct-payments/checkout-client';
import {
  DIRECT_PRINT_EXTRA_CHAPTER_CENTS,
  DIRECT_PRINT_GROUND_CENTS,
  DIRECT_PRINT_PRICES,
  type DirectPrintOptions,
} from '@/lib/direct-payments/catalog';

interface Story {
  storyId: string;
  title: string;
  synopsis: string;
  authorId?: string;
  frontCoverImageUrl?: string;
  chapterCount: number;
}

export interface PrintingOption {
  serviceCode: string;
  credits: number;
  isActive: boolean;
  title: string;
  description: string;
  editionRevision?: string;
}

export interface PaymentOrderBreakdown {
  basePrice: number;
  extraChaptersCost: number;
  extraCopiesCost: number;
  shippingCost: number;
  fasterDeliveryCredits: number;
}

export interface PaymentOrderDetails {
  recipient?: { name: string; email: string; phone_number: string; recipient_tax_id?: string };
  recipientSource?: 'purchaser' | 'someone_else';
  numberOfCopies: number;
  totalCost: number;
  deliveryPriority: PrintDeliveryPriority;
  breakdown: PaymentOrderBreakdown;
}

interface PaymentStepProps {
  address: {
    addressId: string;
    country: string;
    line1: string;
    line2?: string;
    city: string;
    postalCode: string;
    stateRegion?: string;
    phone?: string;
  };
  story: Story;
  selectedPrintingOption: PrintingOption | null;
  onSelectPrintingOption: Dispatch<SetStateAction<PrintingOption | null>>;
  deliveryPriority: PrintDeliveryPriority;
  onSelectDeliveryPriority: (priority: PrintDeliveryPriority) => void;
  onBack: () => void;
  onPlaceOrder: (order: PaymentOrderDetails) => void;
  loading: boolean;
  refreshVersion?: number;
  showDeliveryRoles?: boolean;
}

interface ServiceResponse {
  serviceCode: string;
  cost: number;
  isActive: boolean;
  name: string;
}

interface ServicesApiResponse {
  success: boolean;
  services: ServiceResponse[];
}

interface PrintOptionsResponse {
  hardcoverAvailable: boolean;
  luluDefault: boolean;
  paperbackAvailable?: boolean;
  squareEditionRevision?: string;
  squareLuluCustomerCountries?: string[];
  automaticLuluRelease?: boolean;
  fasterDeliveryCredits?: number | null;
}

export default function PaymentStep({
  story,
  address,
  selectedPrintingOption,
  onSelectPrintingOption,
  deliveryPriority: preferredDeliveryPriority,
  onSelectDeliveryPriority,
  onBack,
  onPlaceOrder,
  loading,
  refreshVersion = 0,
  showDeliveryRoles = false,
}: PaymentStepProps) {
  const tPrintOrder = useTranslations('PrintOrder');
  const tDirect = useTranslations('DirectPayments');
  const directPayments = useDirectPayments();
  const locale = useLocale();
  const deliveryId = useId();
  const confirmationId = useId();
  const [extraChapterCost, setExtraChapterCost] = useState<number>(0);
  const [extraBookCopyCost, setExtraBookCopyCost] = useState<number>(0);
  const [shippingCost, setShippingCost] = useState<number>(0);
  const [userCredits, setUserCredits] = useState<number>(0);
  const [numberOfCopies, setNumberOfCopies] = useState<number>(1);
  const [loadingData, setLoadingData] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [deliveryQuote, setDeliveryQuote] = useState<{
    body: string;
    refreshVersion: number;
    credits: number | null;
  }>();

  const { user } = useUser();
  const [options, setOptions] = useState<PrintingOption[]>([]);
  const [settings, setSettings] = useState<PrintOptionsResponse>();
  const isSquare = Boolean(selectedPrintingOption?.editionRevision);
  const [contacts, setContacts] = useState<
    Partial<Record<'purchaser' | 'someone_else', { name?: string; email?: string; phone?: string }>>
  >({});
  const [recipientName, setRecipientName] = useState<string>();
  const [recipientEmail, setRecipientEmail] = useState<string>();
  const [recipientPhone, setRecipientPhone] = useState<string>();
  const [recipientSource, setRecipientSource] = useState<'' | 'purchaser' | 'someone_else'>('');
  const [taxId, setTaxId] = useState('');
  const purchaserEmail = user?.primaryEmailAddress?.emailAddress ?? '';
  const [profileName, setProfileName] = useState<{ id: string; name: string }>();
  useEffect(() => {
    if (!user?.id || user.fullName?.trim() || !showDeliveryRoles) return;
    const controller = new AbortController();
    const id = user.id;
    void fetch('/api/profile', { signal: controller.signal, cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        const name = data?.author?.displayName?.trim();
        if (name && !controller.signal.aborted) setProfileName({ id, name });
      })
      .catch(() => {
        /* The purchaser can still fill in their name. */
      });
    return () => controller.abort();
  }, [user?.id, user?.fullName, showDeliveryRoles]);
  const knownName =
    user?.fullName?.trim() || (profileName && profileName.id === user?.id ? profileName.name : '');
  const purchaserName = knownName || purchaserEmail;
  const usePurchaser = !showDeliveryRoles || recipientSource === 'purchaser';
  const defaultName = usePurchaser ? knownName : '';
  const defaultEmail = usePurchaser ? purchaserEmail : '';
  const defaultPhone = usePurchaser ? (address.phone ?? '') : '';
  const name = (recipientName ?? defaultName).trim();
  const email = (recipientEmail ?? defaultEmail).trim();
  const phone = (recipientPhone ?? defaultPhone).trim();
  const country = address.country.trim().toUpperCase();
  const countryLabel = /^[A-Z]{2}$/.test(country)
    ? new Intl.DisplayNames(locale, { type: 'region', fallback: 'code' }).of(country)
    : country;
  const regionLabel =
    subdivisionOptions(country, locale).find(
      ({ value }) => value === address.stateRegion?.toUpperCase(),
    )?.label ?? address.stateRegion;
  const squareLuluEligible = settings?.squareLuluCustomerCountries?.includes(country) ?? false;
  const requiresCarrierContact = isSquare ? squareLuluEligible : Boolean(settings?.luluDefault);
  const timing = {
    usesLulu: Boolean(settings?.luluDefault) && (!isSquare || squareLuluEligible),
    automaticLuluRelease: settings?.automaticLuluRelease,
  };
  const advertisedDeliveryCredits = timing.usesLulu
    ? (settings?.fasterDeliveryCredits ?? null)
    : null;
  const squareLuluDestinationBlocked = isSquare && settings?.luluDefault && !squareLuluEligible;
  const needsTaxId = requiresCarrierContact && luluRequiresTaxId(country);
  const showRecipientForm = showDeliveryRoles || requiresCarrierContact;
  const addressIssue = requiresCarrierContact
    ? luluAddressIssue({
        street1: address.line1,
        street2: address.line2,
        city: address.city,
        postcode: address.postalCode ?? '',
        country_code: country,
        state_code: address.stateRegion,
      })
    : undefined;
  const contactValid =
    !showRecipientForm ||
    ((!showDeliveryRoles || Boolean(recipientSource)) &&
      name.length > 0 &&
      name.length <= 120 &&
      email.length <= 255 &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
      phone.length <= 30 &&
      (!requiresCarrierContact ||
        !luluContactIssue({
          name,
          phone_number: phone,
          country_code: country,
          recipient_tax_id: taxId.trim(),
        })));
  const recipient = showRecipientForm
    ? {
        name,
        email,
        phone_number: phone,
        ...(needsTaxId ? { recipient_tax_id: taxId.trim() } : {}),
      }
    : undefined;
  const quoteBody =
    advertisedDeliveryCredits !== null &&
    selectedPrintingOption &&
    !addressIssue &&
    contactValid &&
    !loadingData
      ? JSON.stringify({
          storyId: story.storyId,
          shippingId: address.addressId,
          printingOption: {
            serviceCode: selectedPrintingOption.serviceCode,
            editionRevision: selectedPrintingOption.editionRevision,
          },
          numberOfCopies,
          recipient,
          recipientSource: recipientSource || undefined,
        })
      : null;
  const currentQuote =
    deliveryQuote?.body === quoteBody && deliveryQuote.refreshVersion === refreshVersion
      ? deliveryQuote
      : undefined;
  const fasterDeliveryCredits = currentQuote?.credits ?? null;
  const checkingDelivery = quoteBody !== null && !currentQuote;
  const deliveryPriority = currentQuote?.credits === null ? 'normal' : preferredDeliveryPriority;
  const selectedFasterDeliveryCredits =
    deliveryPriority === 'faster' ? (fasterDeliveryCredits ?? advertisedDeliveryCredits ?? 0) : 0;
  const directFormat = isSquare
    ? 'square'
    : selectedPrintingOption?.serviceCode === 'printedHardCover'
      ? 'hardcover'
      : 'softcover';
  const directPrintOptions: DirectPrintOptions = {
    format: directFormat,
    copies: numberOfCopies,
    delivery: deliveryPriority === 'faster' ? 'ground' : 'mail',
  };
  const checkout = useDirectCheckout(
    directPayments && selectedPrintingOption && !loadingData
      ? {
          product: 'print',
          targetId: story.storyId,
          options: directPrintOptions,
        }
      : null,
  );
  const printPrice = DIRECT_PRINT_PRICES[directFormat];
  const euros = (cents: number) => formatEuros(cents, locale);

  const fetchPrintingOptions = useCallback(
    async (signal: AbortSignal) => {
      try {
        const [response, availability] = await Promise.all([
          directPayments ? null : fetch('/api/pricing/services', { cache: 'no-store', signal }),
          fetch('/api/print-requests/options?' + new URLSearchParams({ storyId: story.storyId }), {
            signal,
          }),
        ]);
        if ((response && !response.ok) || !availability.ok) {
          throw new Error('Failed to fetch pricing data');
        }

        const data: ServicesApiResponse = response
          ? await response.json()
          : { success: true, services: [] };

        const settings: PrintOptionsResponse = await availability.json();
        if (signal.aborted) return;
        setSettings(settings);
        const isSquare = Boolean(settings.squareEditionRevision);
        if (
          !settings.luluDefault ||
          settings.fasterDeliveryCredits == null ||
          (isSquare && !settings.squareLuluCustomerCountries?.includes(country))
        ) {
          onSelectDeliveryPriority('normal');
        }
        const formats = [
          ...(settings.paperbackAvailable !== false ? ['printedSoftCover'] : []),
          ...(settings.hardcoverAvailable ? ['printedHardCover'] : []),
        ].flatMap((serviceCode) => {
          const service = data.services.find((s) => s.isActive && s.serviceCode === serviceCode);
          if (!directPayments && !service) return [];
          const title = tPrintOrder(
            isSquare
              ? 'payment.squareHardcoverTitle'
              : serviceCode === 'printedHardCover'
                ? 'payment.hardcoverTitle'
                : 'payment.softcoverTitle',
          );
          return [
            {
              serviceCode,
              title,
              credits: service?.cost ?? 0,
              isActive: true,
              description: title,
              editionRevision: settings.squareEditionRevision,
            },
          ];
        });
        setOptions(formats);
        if (!formats.length && settings.paperbackAvailable === false) {
          setError(tPrintOrder('errors.squareUnavailable'));
          return;
        }
        if (!formats.length) throw new Error('No active print formats');
        if (
          !directPayments &&
          isSquare &&
          !['shippingCost', 'extraBookCopy'].every((serviceCode) =>
            data.services.some(
              (service) => service.serviceCode === serviceCode && service.isActive,
            ),
          )
        ) {
          setError(tPrintOrder('errors.squareUnavailable'));
          return;
        }

        // Get extra chapter cost
        const extraChapter = data.services.find(
          (service: ServiceResponse) =>
            service.isActive && service.serviceCode === 'extraChapterCost',
        );
        setExtraChapterCost(extraChapter?.cost ?? 0);

        // Get extra book copy cost
        const extraBookCopy = data.services.find(
          (service: ServiceResponse) => service.isActive && service.serviceCode === 'extraBookCopy',
        );
        setExtraBookCopyCost(extraBookCopy?.cost ?? 0);

        // Get shipping cost
        const shipping = data.services.find(
          (service: ServiceResponse) => service.isActive && service.serviceCode === 'shippingCost',
        );
        setShippingCost(shipping?.cost ?? 0);

        onSelectPrintingOption(
          (previous) =>
            formats.find((format) => format.serviceCode === previous?.serviceCode) ?? formats[0],
        );
      } catch (error) {
        if (signal.aborted) return;
        console.error('Error fetching printing options:', error);
        setError(tPrintOrder('errors.loadPricingFailed'));
      }
    },
    [
      directPayments,
      tPrintOrder,
      story.storyId,
      onSelectPrintingOption,
      onSelectDeliveryPriority,
      country,
    ],
  );

  const fetchUserCredits = useCallback(
    async (signal: AbortSignal) => {
      try {
        const response = await fetch('/api/my-credits', { cache: 'no-store', signal });
        if (!response.ok) {
          throw new Error('Failed to fetch user credits');
        }
        const data = await response.json();
        if (signal.aborted) return;
        setUserCredits(data.currentBalance || 0);
      } catch (error) {
        if (signal.aborted) return;
        console.error('Error fetching user credits:', error);
        setError(tPrintOrder('errors.fetchCreditsFailed'));
      }
    },
    [tPrintOrder],
  );
  useEffect(() => {
    const controller = new AbortController();
    setLoadingData(true);
    setError(null);
    const fetchData = async () => {
      await Promise.all([
        fetchPrintingOptions(controller.signal),
        directPayments ? null : fetchUserCredits(controller.signal),
      ]);
      if (!controller.signal.aborted) setLoadingData(false);
    };

    fetchData();
    return () => controller.abort();
  }, [directPayments, fetchPrintingOptions, fetchUserCredits, refreshVersion]);

  useEffect(() => {
    setDeliveryQuote(undefined);
    if (!quoteBody) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      let credits: number | null = null;
      try {
        const response = await fetch('/api/print-requests/options', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: quoteBody,
          cache: 'no-store',
          signal: controller.signal,
        });
        if (response.ok) {
          const result: Pick<PrintOptionsResponse, 'fasterDeliveryCredits'> = await response.json();
          credits = result.fasterDeliveryCredits ?? null;
        }
      } catch {
        // Standard delivery stays available if the supplier quote cannot be checked.
      }
      if (controller.signal.aborted) return;
      setDeliveryQuote({ body: quoteBody, refreshVersion, credits });
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [quoteBody, refreshVersion]);

  useEffect(() => {
    if (currentQuote?.credits === null) onSelectDeliveryPriority('normal');
  }, [currentQuote, onSelectDeliveryPriority]);

  const calculateExtraChapters = () => {
    // Base price includes first 4 chapters, charge for additional chapters only
    return isSquare ? 0 : Math.max(0, story.chapterCount - 4);
  };

  const calculateExtraCopiesCost = () => {
    // First copy is included in base price, charge for additional copies
    const extraCopies = Math.max(0, numberOfCopies - 1);
    return extraCopies * extraBookCopyCost;
  };

  const getCostBreakdown = (): PaymentOrderBreakdown | null => {
    if (!selectedPrintingOption) {
      return null;
    }
    const extraChapters = calculateExtraChapters();
    return {
      basePrice: selectedPrintingOption.credits,
      extraChaptersCost: extraChapters * extraChapterCost * numberOfCopies,
      extraCopiesCost: calculateExtraCopiesCost(),
      shippingCost,
      fasterDeliveryCredits: selectedFasterDeliveryCredits,
    };
  };

  const calculateTotalCost = () => {
    const breakdown = getCostBreakdown();
    if (!breakdown) {
      return 0;
    }
    return (
      breakdown.basePrice +
      breakdown.extraChaptersCost +
      breakdown.extraCopiesCost +
      breakdown.shippingCost +
      breakdown.fasterDeliveryCredits
    );
  };

  const hasInsufficientCredits = () => {
    const totalCost = calculateTotalCost();
    return userCredits < totalCost;
  };

  const canPlaceOrder = () => {
    return (
      !error &&
      !addressIssue &&
      !squareLuluDestinationBlocked &&
      contactValid &&
      (deliveryPriority === 'normal' || fasterDeliveryCredits !== null) &&
      options.some((option) => option.serviceCode === selectedPrintingOption?.serviceCode) &&
      (directPayments ? Boolean(checkout.quote) && !checkout.busy : !hasInsufficientCredits()) &&
      !loading
    );
  };

  const handlePlaceOrderClick = () => {
    if (canPlaceOrder()) {
      setShowConfirmModal(true);
    }
  };

  const handleConfirmOrder = () => {
    const breakdown = getCostBreakdown();
    if (!breakdown || !canPlaceOrder()) {
      return;
    }
    setShowConfirmModal(false);
    if (directPayments && selectedPrintingOption) {
      void checkout.purchase({
        kind: 'print',
        storyId: story.storyId,
        body: {
          storyId: story.storyId,
          shippingId: address.addressId,
          recipient,
          recipientSource: recipientSource || undefined,
          printingOption: {
            serviceCode: selectedPrintingOption.serviceCode,
            editionRevision: selectedPrintingOption.editionRevision,
          },
          deliveryPriority,
          numberOfCopies,
        },
      });
      return;
    }
    onPlaceOrder({
      numberOfCopies,
      totalCost: calculateTotalCost(),
      deliveryPriority,
      breakdown,
      ...(recipient ? { recipient } : {}),
      ...(recipientSource ? { recipientSource } : {}),
    });
  };

  if (loadingData) {
    return (
      <div>
        <h2 className="card-title mb-4">{tPrintOrder('steps.payment')}</h2>
        <div className="flex items-center justify-center min-h-[200px]">
          <span className="loading loading-spinner loading-lg"></span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <h2 className="card-title mb-4">{tPrintOrder('steps.payment')}</h2>
        <div className="alert alert-error">
          <span>{error}</span>
        </div>
        <div className="card-actions justify-between mt-6">
          <button className="btn btn-ghost" onClick={onBack}>
            {tPrintOrder('buttons.back')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Order Summary & Credits Info */}
      {selectedPrintingOption && (
        <div className="grid md:grid-cols-2 gap-6 mb-6">
          {/* Order Summary */}
          <div>
            <h3 className="text-lg font-semibold mb-4">{tPrintOrder('payment.orderSummary')}</h3>
            {options.length > 1 ? (
              <label className="form-control mb-4">
                {tPrintOrder('payment.binding')}
                <select
                  className="select select-bordered"
                  value={selectedPrintingOption.serviceCode}
                  onChange={(event) => {
                    const next = options.find(
                      (format) => format.serviceCode === event.target.value,
                    );
                    if (next) onSelectPrintingOption(next);
                  }}
                >
                  {options.map((format) => (
                    <option key={format.serviceCode} value={format.serviceCode}>
                      {format.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>{selectedPrintingOption.title}</p>
            )}
            {showDeliveryRoles && (
              <div className="mt-4 space-y-3">
                <dl className="grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="font-semibold">{tPrintOrder('payment.purchaser')}</dt>
                    <dd>{purchaserName}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="font-semibold">{tPrintOrder('payment.proofRecipient')}</dt>
                    <dd className="break-all">{purchaserEmail}</dd>
                  </div>
                </dl>
                <label className="form-control">
                  <span className="font-semibold">{tPrintOrder('payment.deliveryRole')}</span>
                  <select
                    className="select select-bordered"
                    value={recipientSource}
                    required
                    onChange={(event) => {
                      const next = event.target.value as typeof recipientSource;
                      if (recipientSource)
                        setContacts((prev) => ({
                          ...prev,
                          [recipientSource]: {
                            name: recipientName,
                            email: recipientEmail,
                            phone: recipientPhone,
                          },
                        }));
                      const previous = next ? contacts[next] : undefined;
                      setRecipientSource(next);
                      setRecipientName(previous?.name);
                      setRecipientEmail(previous?.email);
                      setRecipientPhone(previous?.phone);
                      setTaxId('');
                    }}
                  >
                    <option value="">{tPrintOrder('payment.chooseDeliveryRole')}</option>
                    <option value="purchaser">{tPrintOrder('payment.deliveryToMe')}</option>
                    <option value="someone_else">
                      {tPrintOrder('payment.deliveryToSomeoneElse')}
                    </option>
                  </select>
                </label>
              </div>
            )}
            {showRecipientForm && (!showDeliveryRoles || recipientSource) && (
              <fieldset className="grid gap-2 my-4">
                <legend className="font-semibold">{tPrintOrder('payment.recipient')}</legend>
                <label>
                  {tPrintOrder('payment.recipientName')}
                  <input
                    className="input input-bordered w-full"
                    autoComplete="shipping name"
                    maxLength={requiresCarrierContact ? luluShippingLimits.name : 120}
                    required
                    value={recipientName ?? defaultName}
                    onChange={(e) => setRecipientName(e.target.value)}
                  />
                </label>
                <label>
                  {tPrintOrder('payment.recipientEmail')}
                  <input
                    className="input input-bordered w-full"
                    autoComplete="shipping email"
                    type="email"
                    maxLength={255}
                    required
                    value={recipientEmail ?? defaultEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                  />
                </label>
                <label>
                  {tPrintOrder(
                    requiresCarrierContact
                      ? 'payment.recipientPhone'
                      : 'payment.optionalRecipientPhone',
                  )}
                  <input
                    className="input input-bordered w-full"
                    autoComplete="shipping tel"
                    type="tel"
                    maxLength={requiresCarrierContact ? luluShippingLimits.phone : 30}
                    required={requiresCarrierContact}
                    value={recipientPhone ?? defaultPhone}
                    onChange={(e) => setRecipientPhone(e.target.value)}
                  />
                </label>
                {needsTaxId && (
                  <label>
                    {tPrintOrder('payment.taxId')}
                    <input
                      className="input input-bordered w-full"
                      type="password"
                      autoComplete="off"
                      maxLength={luluShippingLimits.taxId}
                      required
                      value={taxId}
                      onChange={(e) => setTaxId(e.target.value)}
                    />
                  </label>
                )}
              </fieldset>
            )}
            {addressIssue && (
              <p className="alert alert-warning mt-3" role="alert">
                {tPrintOrder(`payment.${addressIssue}`)}
              </p>
            )}
            {squareLuluDestinationBlocked && (
              <p className="alert alert-warning mt-3" role="alert">
                {tPrintOrder('errors.destinationUnavailable')}
              </p>
            )}

            {advertisedDeliveryCredits !== null && (
              <fieldset className="my-4 space-y-2">
                <legend className="font-semibold">{tPrintOrder('delivery.title')}</legend>
                {(['normal', 'faster'] as const).map((priority) => (
                  <label
                    key={priority}
                    className="flex items-start gap-3 rounded-box border border-base-300 p-3 has-checked:border-primary has-disabled:opacity-70 has-enabled:cursor-pointer"
                  >
                    <input
                      type="radio"
                      name={`${deliveryId}-priority`}
                      className="radio radio-primary radio-sm mt-0.5 shrink-0"
                      value={priority}
                      checked={deliveryPriority === priority}
                      disabled={priority === 'faster' && fasterDeliveryCredits === null}
                      aria-labelledby={`${deliveryId}-label-${priority}`}
                      aria-describedby={`${deliveryId}-description-${priority}${priority === 'faster' ? ` ${deliveryId}-price` : ''}`}
                      onChange={() => onSelectDeliveryPriority(priority)}
                    />
                    <span className="flex min-w-0 flex-col gap-1">
                      <span id={`${deliveryId}-label-${priority}`} className="font-semibold">
                        {tPrintOrder(`delivery.${priority}`)}
                      </span>
                      <span id={`${deliveryId}-description-${priority}`} className="text-sm">
                        {tPrintOrder(`delivery.${priority}Description`)}
                      </span>
                      {priority === 'faster' && (
                        <span id={`${deliveryId}-price`} className="text-sm font-medium">
                          {directPayments
                            ? `+${euros(DIRECT_PRINT_GROUND_CENTS)}`
                            : tPrintOrder('delivery.extraCredits', {
                                count: fasterDeliveryCredits ?? advertisedDeliveryCredits,
                              })}
                        </span>
                      )}
                    </span>
                  </label>
                ))}
                {fasterDeliveryCredits === null && (
                  <p role="status" className="text-sm">
                    {tPrintOrder(
                      checkingDelivery
                        ? 'delivery.checking'
                        : currentQuote
                          ? 'delivery.unavailable'
                          : 'delivery.detailsRequired',
                    )}
                  </p>
                )}
              </fieldset>
            )}

            {/* Number of Copies Control */}
            <div className="space-y-2">
              <div className="flex justify-between items-center py-2">
                <span className="font-semibold">{tPrintOrder('payment.numberOfCopies')}:</span>
                <div className="flex items-center gap-2">
                  <button
                    className="btn btn-sm btn-circle btn-outline"
                    onClick={() => setNumberOfCopies(Math.max(1, numberOfCopies - 1))}
                    disabled={numberOfCopies <= 1}
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min="1"
                    max="10"
                    value={numberOfCopies}
                    onChange={(e) => {
                      const value = parseInt(e.target.value) || 1;
                      setNumberOfCopies(Math.min(10, Math.max(1, value)));
                    }}
                    className="input input-sm input-bordered w-16 text-center"
                  />
                  <button
                    className="btn btn-sm btn-circle btn-outline"
                    onClick={() => setNumberOfCopies(Math.min(10, numberOfCopies + 1))}
                    disabled={numberOfCopies >= 10}
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="divider my-2"></div>

              <div className="flex justify-between">
                <span>
                  {tPrintOrder('payment.basePrice')}
                  {!isSquare && ` (${tPrintOrder('payment.includesFourChapters')})`}:
                </span>
                <span className="whitespace-nowrap">
                  {directPayments
                    ? euros(printPrice.firstCopy)
                    : `${selectedPrintingOption.credits} ${tPrintOrder('payment.credits')}`}
                </span>
              </div>
              {numberOfCopies > 1 && (
                <div className="flex justify-between">
                  <span>
                    {tPrintOrder('payment.extraBookCopies')} ({numberOfCopies - 1}):
                  </span>
                  <span className="whitespace-nowrap">
                    {directPayments
                      ? euros(printPrice.extraCopy * (numberOfCopies - 1))
                      : `${calculateExtraCopiesCost()} ${tPrintOrder('payment.credits')}`}
                  </span>
                </div>
              )}
              {calculateExtraChapters() > 0 && (
                <div className="flex justify-between">
                  <span>
                    {tPrintOrder('payment.extraChapters')} ({calculateExtraChapters()}
                    {numberOfCopies > 1
                      ? ` × ${numberOfCopies} ${tPrintOrder('payment.copiesLabel')}`
                      : ''}
                    ):
                  </span>
                  <span className="whitespace-nowrap">
                    {directPayments
                      ? euros(
                          calculateExtraChapters() *
                            DIRECT_PRINT_EXTRA_CHAPTER_CENTS *
                            numberOfCopies,
                        )
                      : `${calculateExtraChapters() * extraChapterCost * numberOfCopies} ${tPrintOrder('payment.credits')}`}
                  </span>
                </div>
              )}
              {!directPayments && (
                <div className="flex justify-between">
                  <span>{tPrintOrder('payment.shippingCost')}:</span>
                  <span>
                    {shippingCost} {tPrintOrder('payment.credits')}
                  </span>
                </div>
              )}
              {selectedFasterDeliveryCredits > 0 && (
                <div className="flex justify-between gap-2">
                  <span>{tPrintOrder('delivery.faster')}</span>
                  <span className="whitespace-nowrap">
                    {directPayments
                      ? euros(DIRECT_PRINT_GROUND_CENTS)
                      : `${selectedFasterDeliveryCredits} ${tPrintOrder('payment.credits')}`}
                  </span>
                </div>
              )}
              {!directPayments && (
                <>
                  <div className="divider"></div>
                  <div className="flex justify-between font-bold text-lg">
                    <span>{tPrintOrder('payment.total')}:</span>
                    <span>
                      {calculateTotalCost()} {tPrintOrder('payment.credits')}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Credits Information */}
          <div>
            <h3 className="text-lg font-semibold mb-4">{tPrintOrder('payment.method')}</h3>
            {directPayments ? (
              <CheckoutPrice {...checkout} totalLabel={tPrintOrder('payment.total')} />
            ) : (
              <div className="space-y-4">
                <div className="alert alert-info">
                  <CreditCard className="w-5 h-5" />
                  <span>{tPrintOrder('payment.creditsInfo')}</span>
                </div>{' '}
                {/* Credits Balance */}
                <div className="card bg-base-200 p-4">
                  <div className="flex justify-center items-center gap-8">
                    <div className="text-center">
                      <span className="text-sm text-gray-600 block mb-1">
                        {tPrintOrder('payment.cost')}
                      </span>
                      <div className="text-2xl font-bold text-primary">
                        {calculateTotalCost()} {tPrintOrder('payment.credits')}
                      </div>
                    </div>
                    <div className="text-center">
                      <span className="text-sm text-gray-600 block mb-1">
                        {tPrintOrder('payment.yourCredits')}
                      </span>
                      <div
                        className={`text-2xl font-bold ${hasInsufficientCredits() ? 'text-error' : 'text-success'}`}
                      >
                        {userCredits} {tPrintOrder('payment.credits')}
                      </div>
                    </div>
                  </div>
                </div>
                {/* Insufficient Credits Warning */}
                {hasInsufficientCredits() && (
                  <div className="alert alert-warning">
                    <div className="flex flex-col items-center">
                      <span className="font-semibold">
                        {tPrintOrder('payment.insufficientCreditsTitle')}
                      </span>
                      <span className="text-sm mt-2">
                        {tPrintOrder('payment.needMoreCredits', {
                          count: calculateTotalCost() - userCredits,
                        })}
                      </span>
                      <a
                        href={`/${locale}/pricing#buy-credits`}
                        className="btn btn-outline btn-sm mt-2"
                      >
                        {tPrintOrder('payment.getMoreCredits')}
                      </a>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <section className="rounded-box border border-base-300 bg-base-100 p-4">
        <h3 className="mb-3 text-lg font-semibold">{tPrintOrder('timing.title')}</h3>
        <PrintOrderTiming timing={timing} />
      </section>

      <div className="card-actions justify-between mt-6">
        <button className="btn btn-ghost" onClick={onBack}>
          {tPrintOrder('buttons.back')}
        </button>
        <button
          className={`btn btn-primary ${loading ? 'loading' : ''}`}
          onClick={handlePlaceOrderClick}
          disabled={!canPlaceOrder()}
        >
          {loading ? (
            <span className="loading loading-spinner loading-sm"></span>
          ) : (
            tPrintOrder('buttons.placeOrder')
          )}
        </button>
      </div>
      {/* Confirmation Modal */}
      {showConfirmModal && (
        <ModalPortal>
          <div
            className="modal modal-open"
            role="dialog"
            aria-modal="true"
            aria-labelledby={confirmationId}
          >
            <div className="modal-box">
              <h3 id={confirmationId} className="font-bold text-lg mb-4">
                {tPrintOrder('payment.confirmOrder')}
              </h3>
              {directPayments ? (
                <div className="space-y-3">
                  <p className="font-medium">
                    {story.title} · {numberOfCopies} × {selectedPrintingOption?.title}
                  </p>
                  {deliveryPriority === 'normal' && (
                    <p className="text-sm">{tDirect('pricing.printShipping')}</p>
                  )}
                  <CheckoutPrice {...checkout} totalLabel={tPrintOrder('payment.total')} />
                </div>
              ) : (
                <p className="text-sm text-base-content/70 mb-6">
                  {tPrintOrder('payment.confirmOrderDescription', { count: calculateTotalCost() })}
                </p>
              )}
              {advertisedDeliveryCredits !== null && (
                <p className="font-semibold">{tPrintOrder(`delivery.${deliveryPriority}`)}</p>
              )}
              {(showDeliveryRoles || directPayments) && (
                <address className="mt-3 not-italic">
                  <p className="font-semibold">{tPrintOrder('payment.shipTo')}</p>
                  <p>{name}</p>
                  {email && <p className="break-all">{email}</p>}
                  {phone && <p>{phone}</p>}
                  <p>{address.line1}</p>
                  {address.line2 && <p>{address.line2}</p>}
                  <p>
                    {[address.city, regionLabel, address.postalCode].filter(Boolean).join(', ')}
                  </p>
                  <p>{countryLabel}</p>
                </address>
              )}
              <div className="modal-action flex-wrap gap-y-2">
                <button
                  className="btn btn-primary"
                  onClick={handleConfirmOrder}
                  disabled={!canPlaceOrder()}
                >
                  {directPayments ? (
                    <CheckoutActionLabel
                      quote={checkout.quote}
                      fallback={tPrintOrder('buttons.confirm')}
                    />
                  ) : (
                    tPrintOrder('buttons.confirm')
                  )}
                </button>
                <button className="btn btn-ghost" onClick={() => setShowConfirmModal(false)}>
                  {tPrintOrder('buttons.cancel')}
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}
