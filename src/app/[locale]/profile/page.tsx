'use client';
import { useLocale, useTranslations } from 'next-intl';
import ReferralCustomer from '@/components/referrals/ReferralCustomer';
import { GENDER_OPTIONS, LITERARY_AGE_OPTIONS } from '@/constants/profileOptions';
import {
  Book,
  Cake,
  CirclePlus,
  CreditCard,
  Flag,
  Globe,
  Mail,
  Phone,
  User,
  VenusAndMars,
} from 'lucide-react';
import React, { useEffect, useState, useCallback } from 'react';
import { useProfileSave } from '@/components/profile/useProfileSave';
import { SUPPORTED_LOCALES } from '@/config/locales';
import { useUser } from '@clerk/nextjs';
import CreditsDisplay from '@/components/CreditsDisplay';
import Link from 'next/link';
import { getCountryOptions } from '@/utils/countries';
import StoryCounter from '@/components/StoryCounter';
import ExperimentalFeaturesSettings from '@/components/profile/ExperimentalFeaturesSettings';
import { AccountBalance } from '@/components/direct-payments/AccountBalance';
import { useDirectPayments } from '@/components/direct-payments/DirectPaymentsProvider';

interface ProfileDetails {
  authorId: string;
  displayName: string;
  gender: string | null;
  literaryAge: string | null;
  preferredLocale: string | null;
  countryOfOrigin: string | null;
  email: string;
  mobilePhone: string | null;
  fiscalNumber: string | null;
  notificationPreference: string | null;
}

export default function AccountProfilePage() {
  const { user } = useUser();
  return <AccountProfile key={user?.id} />;
}

function AccountProfile() {
  const locale = useLocale();
  const t = useTranslations('ProfilePage');
  const directPayments = useDirectPayments();
  const { isLoaded, isSignedIn, user } = useUser();
  const [loading, setLoading] = useState(true);
  const [credits, setCredits] = useState(0);
  const [storyCounts, setStoryCounts] = useState<{ completed: number; drafts: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  type EditableField = Exclude<keyof ProfileDetails, 'authorId' | 'email'>;
  const { status: fieldStatus, save, flush: flushFieldSave } = useProfileSave<EditableField>();
  const [experimentalFeaturesEnabled, setExperimentalFeaturesEnabled] = useState<boolean | null>(
    null,
  );
  const [profile, setProfile] = useState<ProfileDetails | null>(null);
  const emailAddr = user?.primaryEmailAddress?.emailAddress || '';
  const fullName = user?.fullName || '';
  const fetchProfileData = useCallback(async () => {
    if (!isLoaded || !isSignedIn) return;
    setError(null);
    try {
      setLoading(true);
      setExperimentalFeaturesEnabled(null);
      const [creditsRes, storyCountRes, profileRes] = await Promise.all([
        directPayments ? null : fetch('/api/my-credits'),
        fetch('/api/stories/count'),
        fetch('/api/profile'),
      ]);

      if (profileRes.ok) {
        const pr = await profileRes.json();
        setExperimentalFeaturesEnabled(
          typeof pr.author.experimentalFeaturesEnabled === 'boolean'
            ? pr.author.experimentalFeaturesEnabled
            : null,
        );
        setProfile({
          authorId: pr.author.authorId,
          displayName: pr.author.displayName || fullName,
          gender: pr.author.gender,
          literaryAge: pr.author.literaryAge,
          preferredLocale: pr.author.preferredLocale || locale,
          countryOfOrigin: pr.author.countryOfOrigin || null,
          email: emailAddr,
          mobilePhone: pr.author.mobilePhone || '',
          fiscalNumber: pr.author.fiscalNumber || '',
          notificationPreference: pr.author.notificationPreference || 'inspiration',
        });
      } else {
        setProfile(null);
        setError(t('errors.loadFailed'));
        return;
      }

      if (creditsRes?.ok) {
        const c = await creditsRes.json();
        setCredits(c.currentBalance || 0);
      }
      if (storyCountRes.ok) {
        const c = await storyCountRes.json();
        if (Number.isInteger(c.completed) && Number.isInteger(c.drafts)) setStoryCounts(c);
      }
    } catch (err) {
      console.error(err);
      setError(t('errors.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [directPayments, isLoaded, isSignedIn, emailAddr, fullName, locale, t]);

  useEffect(() => {
    fetchProfileData();
  }, [fetchProfileData]);

  const handleFieldChange = (
    field: EditableField,
    value: string | null,
    opts?: { immediate?: boolean },
  ) => {
    if (!profile) return;
    setProfile((previous) => (previous ? { ...previous, [field]: value } : previous));
    save(field, value, profile.authorId, opts?.immediate);
  };

  const feedback = (field: EditableField) => {
    const status = fieldStatus[field];
    const failed = status === 'error' || status === 'invalidFiscalNumber';
    return (
      <div
        id={`status-${field}`}
        role="status"
        className={`text-sm mt-1 ${failed ? 'text-error' : 'text-base-content/75'}`}
      >
        {status === 'saving' && t('actions.saving')}
        {status === 'saved' && t('actions.saved')}
        {status === 'invalidFiscalNumber' && t('errors.invalidFiscalNumber')}
        {status === 'error' && profile && (
          <>
            {t('errors.saveFailed')}
            <button
              type="button"
              className="btn btn-link btn-sm"
              onClick={() => save(field, profile[field], profile.authorId, true)}
            >
              {t('actions.retry')}
            </button>
          </>
        )}
      </div>
    );
  };

  if (isLoaded && !isSignedIn) {
    return <div className="p-8 text-center">{t('signInPrompt')}</div>;
  }

  if (isLoaded && !loading && !profile && error) {
    return (
      <div role="alert" className="p-8 text-center text-error">
        {error}
      </div>
    );
  }

  if (!isLoaded || loading || !profile) {
    return (
      <div className="flex justify-center items-center min-h-[50vh]">
        <span className="loading loading-spinner loading-lg" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-base-200">
      <div className="container mx-auto p-4 sm:p-8">
        <div className="prose max-w-none mb-8">
          <h1 className="text-4xl font-bold">{t('title')}</h1>
          <p className="text-lg">{t('intro')}</p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-8">
            {/* Profile Details */}
            <div className="card bg-base-100 shadow-xl">
              <div className="card-body">
                <h2 className="card-title text-2xl text-primary flex items-center">
                  <User className="mr-2" /> {t('details.title')}
                </h2>
                <p className="text-sm opacity-80 mb-6">{t('details.description')}</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="form-control lg:space-y-2">
                    <label htmlFor="profile-displayName" className="label block mb-1">
                      <span className="label-text font-semibold flex items-center">
                        <User className="mr-2" />
                        {t('details.displayName')}
                      </span>
                    </label>
                    <input
                      id="profile-displayName"
                      aria-describedby="status-displayName"
                      aria-invalid={
                        fieldStatus.displayName === 'error' ||
                        fieldStatus.displayName === 'invalidFiscalNumber'
                      }
                      className="input input-bordered w-full"
                      value={profile.displayName}
                      onChange={(e) => handleFieldChange('displayName', e.target.value)}
                      onBlur={() => flushFieldSave('displayName')}
                    />
                    {feedback('displayName')}
                  </div>
                  <div className="form-control lg:space-y-2">
                    <label htmlFor="profile-gender" className="label block mb-1">
                      <span className="label-text font-semibold flex items-center">
                        <VenusAndMars className="mr-2" />
                        {t('details.gender')}
                      </span>
                    </label>
                    <select
                      id="profile-gender"
                      aria-describedby="status-gender"
                      aria-invalid={
                        fieldStatus.gender === 'error' ||
                        fieldStatus.gender === 'invalidFiscalNumber'
                      }
                      className="select select-bordered w-full"
                      value={profile.gender || ''}
                      onChange={(e) =>
                        handleFieldChange('gender', e.target.value || null, { immediate: true })
                      }
                    >
                      <option value="">{t('details.selectGender')}</option>
                      {GENDER_OPTIONS.map((g) => (
                        <option key={g} value={g}>
                          {t(`genderOptions.${g}`)}
                        </option>
                      ))}
                    </select>
                    {feedback('gender')}
                  </div>
                  <div className="form-control lg:space-y-2">
                    <label htmlFor="profile-literaryAge" className="label block mb-1">
                      <span className="label-text font-semibold flex items-center">
                        <Cake className="mr-2" />
                        {t('details.ageRange')}
                      </span>
                    </label>
                    <select
                      id="profile-literaryAge"
                      aria-describedby="status-literaryAge"
                      aria-invalid={
                        fieldStatus.literaryAge === 'error' ||
                        fieldStatus.literaryAge === 'invalidFiscalNumber'
                      }
                      className="select select-bordered w-full"
                      value={profile.literaryAge || ''}
                      onChange={(e) =>
                        handleFieldChange('literaryAge', e.target.value || null, {
                          immediate: true,
                        })
                      }
                    >
                      <option value="">{t('details.selectAge')}</option>
                      {LITERARY_AGE_OPTIONS.map((a) => (
                        <option key={a} value={a}>
                          {t(`ageOptions.${a}`)}
                        </option>
                      ))}
                    </select>
                    {feedback('literaryAge')}
                  </div>
                </div>
              </div>
            </div>

            {/* Contact Info */}
            <div className="card bg-base-100 shadow-xl">
              <div className="card-body">
                <h2 className="card-title text-2xl text-primary flex items-center">
                  <Mail className="mr-2" /> {t('contact.title')}
                </h2>
                <p className="text-sm opacity-80 mb-6">{t('contact.description')}</p>
                <div className="grid gap-6 md:grid-cols-2">
                  <div className="form-control lg:space-y-2">
                    <label className="label block mb-1">
                      <span className="label-text font-semibold flex items-center">
                        <Mail className="mr-2" />
                        {t('contact.email')}
                      </span>
                    </label>
                    <input
                      type="email"
                      className="input input-bordered w-full"
                      value={profile.email}
                      disabled
                    />
                  </div>
                  <div className="form-control lg:space-y-2">
                    <label htmlFor="profile-mobilePhone" className="label block mb-1">
                      <span className="label-text font-semibold flex items-center">
                        <Phone className="mr-2" />
                        {t('contact.mobile')}
                      </span>
                    </label>
                    <input
                      id="profile-mobilePhone"
                      aria-describedby="status-mobilePhone"
                      aria-invalid={
                        fieldStatus.mobilePhone === 'error' ||
                        fieldStatus.mobilePhone === 'invalidFiscalNumber'
                      }
                      type="tel"
                      className="input input-bordered w-full"
                      value={profile.mobilePhone || ''}
                      onChange={(e) => handleFieldChange('mobilePhone', e.target.value)}
                      onBlur={() => flushFieldSave('mobilePhone')}
                      placeholder={t('contact.mobilePlaceholder')}
                    />
                    {feedback('mobilePhone')}
                  </div>
                  <div className="form-control lg:space-y-2">
                    <label htmlFor="profile-preferredLocale" className="label block mb-1">
                      <span className="label-text font-semibold flex items-center">
                        <Globe className="mr-2" />
                        {t('contact.language')}
                      </span>
                    </label>
                    <select
                      id="profile-preferredLocale"
                      aria-describedby="status-preferredLocale"
                      aria-invalid={
                        fieldStatus.preferredLocale === 'error' ||
                        fieldStatus.preferredLocale === 'invalidFiscalNumber'
                      }
                      className="select select-bordered w-full"
                      value={profile.preferredLocale || ''}
                      onChange={(e) =>
                        handleFieldChange('preferredLocale', e.target.value, { immediate: true })
                      }
                    >
                      {SUPPORTED_LOCALES.map((loc) => (
                        <option key={loc} value={loc}>
                          {t(`languages.${loc}`)}
                        </option>
                      ))}
                    </select>
                    {feedback('preferredLocale')}
                  </div>
                  <div className="form-control lg:space-y-2">
                    <label htmlFor="profile-countryOfOrigin" className="label block mb-1">
                      <span className="label-text font-semibold flex items-center">
                        <Flag className="mr-2" />
                        {t('contact.country')}
                      </span>
                    </label>
                    <select
                      id="profile-countryOfOrigin"
                      aria-describedby="status-countryOfOrigin"
                      aria-invalid={
                        fieldStatus.countryOfOrigin === 'error' ||
                        fieldStatus.countryOfOrigin === 'invalidFiscalNumber'
                      }
                      className="select select-bordered w-full"
                      value={profile.countryOfOrigin || ''}
                      onChange={(e) =>
                        handleFieldChange('countryOfOrigin', e.target.value || null, {
                          immediate: true,
                        })
                      }
                    >
                      <option value="">{t('contact.countryPlaceholder')}</option>
                      {getCountryOptions(locale).map(({ value, label }) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                    {feedback('countryOfOrigin')}
                  </div>
                </div>
              </div>
            </div>

            <ReferralCustomer />

            {/* Notification Preferences */}
            <div className="card bg-base-100 shadow-xl">
              <div className="card-body">
                <h2 className="card-title text-2xl text-primary flex items-center">
                  <Mail className="mr-2" /> {t('notifications.title')}
                </h2>
                <p className="text-sm opacity-80 mb-6">{t('notifications.intro')}</p>
                <div className="form-control lg:space-y-2 max-w-md">
                  <label htmlFor="profile-notificationPreference" className="label block mb-1">
                    <span className="label-text font-semibold flex items-center">
                      {t('notifications.label')}
                    </span>
                  </label>
                  <select
                    id="profile-notificationPreference"
                    aria-describedby="status-notificationPreference"
                    aria-invalid={
                      fieldStatus.notificationPreference === 'error' ||
                      fieldStatus.notificationPreference === 'invalidFiscalNumber'
                    }
                    className="select select-bordered w-full"
                    value={profile.notificationPreference || 'inspiration'}
                    onChange={(e) =>
                      handleFieldChange('notificationPreference', e.target.value, {
                        immediate: true,
                      })
                    }
                  >
                    <option value="essential">{t('notifications.options.essential.label')}</option>
                    <option value="inspiration">
                      {t('notifications.options.inspiration.label')}
                    </option>
                    <option value="news">{t('notifications.options.news.label')}</option>
                  </select>
                  {feedback('notificationPreference')}
                  <p className="text-sm mt-2 italic opacity-90">
                    {t(
                      `notifications.options.${profile.notificationPreference || 'inspiration'}.description`,
                    )}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-8">
            {/* Billing Account */}
            <div className="card bg-base-100 shadow-xl">
              <div className="card-body">
                <h2 className="card-title text-primary flex items-center">
                  <CreditCard className="mr-2" /> {t('billing.title')}
                </h2>
                <div className="form-control lg:space-y-2 mb-4">
                  <label htmlFor="profile-fiscalNumber" className="label block mb-1">
                    <span className="label-text font-semibold">{t('billing.vatNumber')}</span>
                  </label>
                  <input
                    id="profile-fiscalNumber"
                    aria-describedby="status-fiscalNumber"
                    aria-invalid={
                      fieldStatus.fiscalNumber === 'error' ||
                      fieldStatus.fiscalNumber === 'invalidFiscalNumber'
                    }
                    className="input input-bordered w-full"
                    value={profile.fiscalNumber || ''}
                    onChange={(e) => handleFieldChange('fiscalNumber', e.target.value)}
                    onBlur={() => flushFieldSave('fiscalNumber')}
                    placeholder={t('billing.vatPlaceholder')}
                  />
                  {feedback('fiscalNumber')}
                </div>
                {directPayments ? (
                  <AccountBalance />
                ) : (
                  <div className="text-center">
                    <CreditsDisplay credits={credits} />
                    <p className="text-xs opacity-70 mt-2">{t('billing.historyHint')}</p>
                    <Link href={`/${locale}/pricing#buy-credits`} className="btn btn-primary mt-4">
                      <CirclePlus className="mr-2" /> {t('billing.addCredits')}
                    </Link>
                  </div>
                )}
              </div>
            </div>

            {/* (Removed explicit Save buttons; autosave in effect.) */}

            {/* Creative Journey */}
            <div className="card bg-base-100 shadow-xl">
              <div className="card-body">
                <h2 className="card-title text-primary flex items-center">
                  <Book className="mr-2" /> {t('journey.title')}
                </h2>
                <p className="opacity-80 text-sm mb-4">{t('journey.description')}</p>
                <Link
                  href={`/${locale}/my-stories`}
                  className="block rounded-2xl transition-transform hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                >
                  <StoryCounter
                    count={storyCounts?.completed ?? null}
                    description={t('journey.booksCreated', { count: storyCounts?.completed ?? 0 })}
                    className="w-full"
                  />
                  {storyCounts && (
                    <p className="mt-2 text-sm text-center">
                      {t('journey.drafts', { count: storyCounts.drafts })}
                    </p>
                  )}
                </Link>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-8">
          <ExperimentalFeaturesSettings
            key={String(experimentalFeaturesEnabled)}
            initialValue={experimentalFeaturesEnabled}
          />
        </div>
      </div>
    </div>
  );
}
