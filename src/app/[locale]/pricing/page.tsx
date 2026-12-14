'use client';

import PricingOffer from '@/components/product-experiments/PricingOffer';
import ModalPortal from '@/components/ModalPortal';
import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CircleHelp,
  Download,
  Gift,
  Info,
  Palette,
  Printer,
  ShoppingCart,
  Volume2,
} from 'lucide-react';
import { Link } from '@/i18n/routing';
import { useTranslations } from 'next-intl';
import ScrollFadeIn from '@/components/ScrollFadeIn';
import {
  initialAuthorGrant,
  PRINTED_FASTER_DELIVERY_SERVICE_CODE,
  SELF_PRINTING_SERVICE_CODE,
} from '@/constants/pricing';
import FaqComponent from '@/components/faq/FaqComponent';
import DirectPricing from '@/components/direct-payments/DirectPricing';
import { useDirectPayments } from '@/components/direct-payments/DirectPaymentsProvider';

interface CreditPackage {
  id: number;
  credits: number;
  price: number;
  popular: boolean;
  bestValue: boolean;
  icon: string;
  key: string;
  dbId: string;
}

interface Service {
  id: string;
  name: string;
  cost: number;
  icon: string;
  serviceCode: string;
  isActive: boolean;
}

export default function PricingPage() {
  return useDirectPayments() ? <DirectPricing /> : <LegacyPricing />;
}

function LegacyPricing() {
  const tPricingPage = useTranslations('PricingPage');
  const tFaq = useTranslations('Faq');
  const [services, setServices] = useState<Service[]>([]);
  const [creditPackages, setCreditPackages] = useState<CreditPackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [packagesLoading, setPackagesLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [packagesError, setPackagesError] = useState<string | null>(null);
  const [selectedInfo, setSelectedInfo] = useState<string | null>(null);
  const infoTexts = {
    textReview: tPricingPage('infoTexts.textReview'),
    imageGeneration: tPricingPage('infoTexts.imageGeneration'),
    printedBooks: tPricingPage('infoTexts.printedBooks'),
    extraChapterCost: tPricingPage('infoTexts.extraChapterCost'),
    selfPrinting: tPricingPage('infoTexts.selfPrinting'),
  };

  const handleInfoClick = (infoType: string) => {
    setSelectedInfo(infoType);
  };

  const closeModal = () => {
    setSelectedInfo(null);
  };
  const fetchServices = useCallback(async () => {
    try {
      const response = await fetch('/api/pricing/services');
      if (!response.ok) {
        throw new Error('Failed to fetch services');
      }
      const data = await response.json();
      setServices(data.services);
    } catch (error) {
      console.error('Error fetching services:', error);
      setError(tPricingPage('errors.loadingFailed'));
    } finally {
      setLoading(false);
    }
  }, [tPricingPage]);

  const fetchCreditPackages = useCallback(async () => {
    try {
      const response = await fetch('/api/pricing/credit-packages');
      if (!response.ok) {
        throw new Error('Failed to fetch credit packages');
      }
      const data = await response.json();
      // Sort packages by price ascending
      const sortedPackages = data.packages.sort(
        (a: CreditPackage, b: CreditPackage) => a.price - b.price,
      );
      setCreditPackages(sortedPackages);
    } catch (error) {
      console.error('Error fetching credit packages:', error);
      setPackagesError(tPricingPage('errors.loadingFailed'));
    } finally {
      setPackagesLoading(false);
    }
  }, [tPricingPage]);

  useEffect(() => {
    fetchServices();
    fetchCreditPackages();
  }, [fetchServices, fetchCreditPackages]);
  const getServiceCost = (serviceCode: string): number => {
    const service = services.find((s) => s.serviceCode === serviceCode);
    return service ? service.cost : 0;
  };

  const getIconComponent = (iconName: string) => {
    // For now, all packages use FaShoppingCart, but this can be extended
    switch (iconName) {
      case 'FaShoppingCart':
      default:
        return <ShoppingCart />;
    }
  };
  return (
    <div className="min-h-screen bg-base-100 text-base-content">
      <div className="container mx-auto px-4 pt-8 pb-12 sm:pt-12">
        {/* Header Section */}
        <ScrollFadeIn>
          <header className="mx-auto max-w-xl text-center">
            <h1 className="text-4xl font-bold text-primary sm:text-5xl">
              {tPricingPage('header.title')}
            </h1>
            <p className="mt-3 text-base text-gray-700 sm:text-xl">
              {tPricingPage('header.subtitle')}
            </p>
          </header>
        </ScrollFadeIn>

        {/* Service Costs Section */}
        <ScrollFadeIn delay={100}>
          <section id="service-costs" className="mt-8 mb-16 sm:mt-12">
            {loading ? (
              <div className="text-center py-12">
                <span className="loading loading-spinner loading-lg"></span>
                <p className="text-lg text-gray-600 mt-4">{tPricingPage('serviceCosts.loading')}</p>
              </div>
            ) : error ? (
              <div className="alert alert-error">
                <span>{error}</span>
              </div>
            ) : (
              <div className="bg-base-200 p-6 rounded-lg shadow-xl max-w-4xl mx-auto">
                <div className="text-lg leading-relaxed">
                  <div className="flex justify-between items-center mb-4">
                    <p className="font-semibold">
                      {tPricingPage('serviceCosts.availableServices')}
                    </p>
                    <p className="font-semibold text-right">
                      {tPricingPage('serviceCosts.creditsHeader')}
                    </p>
                  </div>
                  <ul className="space-y-3">
                    <li className="flex items-center justify-between">
                      <span className="flex items-center">
                        <BookOpen className="mr-2 text-primary" />
                        {tPricingPage('serviceCosts.services.generateEbook')}
                      </span>
                      <span className="font-semibold">{getServiceCost('eBookGeneration')}</span>
                    </li>

                    <li className="flex items-center justify-between">
                      <span className="flex items-center">
                        <Volume2 className="mr-2 text-primary" />
                        {tPricingPage('serviceCosts.services.narrateAudiobook')}
                      </span>
                      <span className="font-semibold">{getServiceCost('audioBookGeneration')}</span>
                    </li>

                    <li>
                      <div className="flex items-center justify-between">
                        <span className="flex items-center">
                          <Palette className="mr-2 text-primary" />
                          {tPricingPage('serviceCosts.services.editBook')}
                        </span>
                      </div>
                      <ul className="ml-8 mt-2 space-y-2">
                        <li className="flex items-center justify-between">
                          <span>* {tPricingPage('serviceCosts.services.manualEditing')}</span>
                          <span className="font-semibold">{getServiceCost('manualEditing')}</span>
                        </li>
                        <li className="flex items-center justify-between">
                          <span className="flex items-center">
                            * {tPricingPage('serviceCosts.services.textReviewAI')}
                            <button
                              onClick={() => handleInfoClick('textReview')}
                              className="ml-2 text-info hover:text-info-focus"
                            >
                              <Info className="text-sm" />
                            </button>
                          </span>
                          <span className="font-semibold">{getServiceCost('AiTextEditing')}</span>
                        </li>
                        <li className="flex items-center justify-between">
                          <span className="flex items-center">
                            * {tPricingPage('serviceCosts.services.generateNewImages')}
                            <button
                              onClick={() => handleInfoClick('imageGeneration')}
                              className="ml-2 text-info hover:text-info-focus"
                            >
                              <Info className="text-sm" />
                            </button>
                          </span>
                          <span className="font-semibold">{getServiceCost('AiImageEditing')}</span>
                        </li>
                      </ul>
                    </li>

                    <li className="flex items-center justify-between">
                      <span className="flex items-center">
                        <Download className="mr-2 text-primary" />
                        {tPricingPage('serviceCosts.services.downloadPdf')}
                        <button
                          onClick={() => handleInfoClick('selfPrinting')}
                          className="ml-2 text-info hover:text-info-focus"
                        >
                          <Info className="text-sm" />
                        </button>
                      </span>
                      <span className="font-semibold">
                        {getServiceCost(SELF_PRINTING_SERVICE_CODE)}
                      </span>
                    </li>

                    <li>
                      <div className="flex items-center justify-between">
                        <span className="flex items-center">
                          <Printer className="mr-2 text-primary" />
                          {tPricingPage('serviceCosts.services.printShipBook')}
                        </span>
                      </div>
                      <ul className="ml-8 mt-2 space-y-2">
                        <li className="flex items-center justify-between">
                          <span className="flex items-center">
                            * {tPricingPage('serviceCosts.services.softCover')}
                            <button
                              onClick={() => handleInfoClick('printedBooks')}
                              className="ml-2 text-info hover:text-info-focus"
                            >
                              <Info className="text-sm" />
                            </button>
                          </span>
                          <span className="font-semibold">
                            {getServiceCost('printedSoftCover')}
                          </span>
                        </li>
                        <li className="flex items-center justify-between">
                          <span>* {tPricingPage('serviceCosts.services.extraBookCopy')}</span>
                          <span className="font-semibold">{getServiceCost('extraBookCopy')}</span>
                        </li>
                        <li className="flex items-center justify-between">
                          <span className="flex items-center">
                            * {tPricingPage('serviceCosts.services.extraChapterCost')}
                            <button
                              onClick={() => handleInfoClick('extraChapterCost')}
                              className="ml-2 text-info hover:text-info-focus"
                            >
                              <Info className="text-sm" />
                            </button>
                          </span>
                          <span className="font-semibold">
                            {getServiceCost('extraChapterCost')}
                          </span>
                        </li>
                        <li className="flex items-center justify-between">
                          <span>* {tPricingPage('serviceCosts.services.shippingCost')}</span>
                          <span className="font-semibold">{getServiceCost('shippingCost')}</span>
                        </li>
                        {services.some(
                          (service) =>
                            service.serviceCode === PRINTED_FASTER_DELIVERY_SERVICE_CODE &&
                            service.isActive &&
                            service.cost > 0,
                        ) && (
                          <li className="flex items-center justify-between gap-2">
                            <span>* {tPricingPage('serviceCosts.services.fasterDelivery')}</span>
                            <span className="font-semibold">
                              +{getServiceCost(PRINTED_FASTER_DELIVERY_SERVICE_CODE)}
                            </span>
                          </li>
                        )}
                      </ul>
                    </li>
                  </ul>
                </div>
              </div>
            )}
          </section>
        </ScrollFadeIn>

        <div className="divider my-16"></div>

        {/* Credit Packages Section */}
        <ScrollFadeIn delay={200}>
          <section id="buy-credits" className="my-16">
            {packagesLoading ? (
              <div className="text-center py-12">
                <span className="loading loading-spinner loading-lg"></span>
                <p className="text-lg text-gray-600 mt-4">{tPricingPage('serviceCosts.loading')}</p>
              </div>
            ) : packagesError ? (
              <div className="alert alert-error">
                <span>{packagesError}</span>
              </div>
            ) : (
              <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-8">
                {creditPackages.map((pkg: CreditPackage) => (
                  <div
                    key={pkg.id}
                    className={`card bg-base-200 shadow-xl relative ${pkg.bestValue ? 'border-2 border-accent' : pkg.popular ? 'border-2 border-secondary' : ''}`}
                  >
                    {pkg.bestValue && (
                      <div className="badge badge-accent absolute -top-3 -right-3 p-2">
                        {tPricingPage('creditPackages.badges.bestValue')}
                      </div>
                    )}
                    {pkg.popular && (
                      <div className="badge badge-secondary absolute -top-3 -right-3 p-2">
                        {tPricingPage('creditPackages.badges.popular')}
                      </div>
                    )}
                    <div className="card-body items-center text-center">
                      <div className="text-4xl text-primary mb-2">{getIconComponent(pkg.icon)}</div>
                      <h3 className="card-title text-3xl">
                        {pkg.credits} {tPricingPage('creditPackages.credits')}
                      </h3>
                      <p className="text-2xl font-semibold my-2">€{pkg.price}</p>
                      <p className="text-sm text-gray-400 mb-4">
                        {tPricingPage(`creditPackages.packages.${pkg.key}.description`)}
                      </p>
                      <div className="card-actions">
                        <Link
                          href={`/buy-credits?package=${pkg.id}`}
                          className="btn btn-primary w-full"
                        >
                          {tPricingPage('creditPackages.buyButton', { credits: pkg.credits })}
                        </Link>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </ScrollFadeIn>

        <div className="divider my-16"></div>

        {/* Why Credits Section */}
        <ScrollFadeIn delay={100}>
          <section
            id="why-credits"
            className="my-16 hero bg-base-200 rounded-box p-4 sm:p-6 lg:p-10"
          >
            <div className="hero-content flex-col lg:flex-row max-w-none w-full px-0 sm:px-2">
              <Gift className="text-7xl text-accent mb-6 lg:mb-0 lg:mr-10" />
              <div>
                <h2 className="text-3xl font-bold mb-4">{tPricingPage('whyCredits.title')}</h2>
                <ul className="list-disc list-inside space-y-2 text-gray-700">
                  <li>
                    <strong>{tPricingPage('whyCredits.benefits.flexibility.title')}</strong>{' '}
                    {tPricingPage('whyCredits.benefits.flexibility.description')}
                  </li>
                  <li>
                    <strong>{tPricingPage('whyCredits.benefits.savings.title')}</strong>{' '}
                    {tPricingPage('whyCredits.benefits.savings.description')}
                  </li>
                  <li>
                    <strong>{tPricingPage('whyCredits.benefits.gifting.title')}</strong>{' '}
                    {tPricingPage('whyCredits.benefits.gifting.description')}
                  </li>
                  <li>
                    <strong>{tPricingPage('whyCredits.benefits.simplicity.title')}</strong>{' '}
                    {tPricingPage('whyCredits.benefits.simplicity.description')}
                  </li>
                </ul>
              </div>
            </div>
          </section>
        </ScrollFadeIn>

        <div className="divider my-16"></div>

        {/* New FAQ Component Section - Pricing Related */}
        <ScrollFadeIn delay={300}>
          <section id="faq-pricing" className="my-16 px-2 sm:px-4">
            <h2 className="text-4xl font-bold text-center mb-10">
              {tPricingPage('morePricingQuestions')}
            </h2>
            <div className="max-w-4xl mx-auto">
              <FaqComponent
                initialSection="credits-pricing-and-payments"
                searchPlaceholder={tFaq('searchPlaceholder')}
                allSectionsLabel={tFaq('allSections')}
                noResultsMessage={tFaq('noResults')}
                loadingMessage={tFaq('loading')}
                errorMessage={tFaq('error')}
              />
            </div>
          </section>
        </ScrollFadeIn>
      </div>

      {/* Info Modal */}
      {selectedInfo && (
        <ModalPortal>
          <div className="modal modal-open">
            <div className="modal-box w-10/12 max-w-xs sm:max-w-sm md:max-w-md lg:max-w-lg mx-4">
              <div className="flex items-start gap-3">
                <Info className="text-info text-2xl mt-1 flex-shrink-0" />
                <p className="text-base leading-relaxed flex-1">
                  {infoTexts[selectedInfo as keyof typeof infoTexts]}
                </p>
              </div>
              <div className="modal-action">
                <button className="btn btn-sm" onClick={closeModal}>
                  {tPricingPage('infoModal.close')}
                </button>
              </div>
            </div>
            <div className="modal-backdrop" onClick={closeModal}></div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}
