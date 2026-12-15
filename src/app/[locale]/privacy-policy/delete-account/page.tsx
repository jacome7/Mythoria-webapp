'use client';

import ModalPortal from '@/components/ModalPortal';
import { buildAuthEntryPath } from '@/lib/auth-return';
import { AlertTriangle, Settings, Trash2, User } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useUser } from '@clerk/nextjs';
import { directBalance, formatEuros } from '@/components/direct-payments/checkout-client';
import { useState } from 'react';

export default function DeleteAccountPage() {
  const locale = useLocale();
  const tDeleteAccount = useTranslations('DeleteAccount');
  const { user, isLoaded } = useUser();
  const [emailConfirmation, setEmailConfirmation] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [review, setReview] = useState<{ userId: string; balance: number }>();
  const balance = review?.userId === user?.id ? review?.balance : undefined;
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const reviewClosure = async () => {
    if (!user || loading || isDeleting) return;
    setLoading(true);
    setConfirmed(false);
    setEmailConfirmation('');
    setReview(undefined);
    try {
      const current = await directBalance();
      if (!Number.isSafeInteger(current.balanceCents) || current.balanceCents < 0)
        throw new Error('Invalid balance');
      setReview({ userId: user.id, balance: current.balanceCents });
    } catch {
      alert(tDeleteAccount('errors.deletionAlert'));
    } finally {
      setLoading(false);
    }
  };
  const handleDeleteAccount = async () => {
    if (!review || isDeleting || balance === undefined || (balance > 0 && !confirmed)) return;
    if (!user || emailConfirmation !== user.primaryEmailAddress?.emailAddress) {
      return;
    }

    setIsDeleting(true);
    try {
      const response = await fetch('/api/user/delete-account', {
        method: 'DELETE',
        body: JSON.stringify({
          expectedUserId: review.userId,
          expectedBalanceCents: balance,
          confirmForfeit: true,
        }),
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (response.status === 409) {
        const body = await response.json();
        alert(
          tDeleteAccount(
            body.error === 'balance_changed'
              ? 'errors.changed'
              : body.error === 'pending_activity'
                ? 'errors.pending'
                : 'errors.deletionAlert',
          ),
        );
        return;
      }
      if (response.ok) {
        // Redirect to homepage or logout page
        // Intentional full page load so all client-side session state is discarded.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = '/';
      } else {
        throw new Error('Failed to delete account');
      }
    } catch (error) {
      console.error('Error deleting account:', error);
      alert(tDeleteAccount('errors.deletionAlert'));
    } finally {
      setIsDeleting(false);
      setReview(undefined);
    }
  };

  const isEmailValid = user?.primaryEmailAddress?.emailAddress === emailConfirmation;
  return (
    <div className="min-h-screen bg-gradient-to-br from-base-100 to-base-200">
      <div className="container mx-auto px-4 py-12 max-w-3xl">
        {/* Header */}
        <div className="text-center mb-12">
          <h1 className="text-4xl font-bold text-primary mb-4">{tDeleteAccount('title')}</h1>
          <p className="text-lg text-gray-600 max-w-2xl mx-auto">{tDeleteAccount('subtitle')}</p>
        </div>

        {!isLoaded ? (
          <div className="flex justify-center items-center h-32">
            <div className="loading loading-spinner loading-lg text-primary"></div>
          </div>
        ) : !user ? (
          // Instructions for non-logged users
          <div className="bg-white shadow-xl rounded-lg p-8 mb-8">
            <div className="flex items-center gap-3 mb-6">
              <User className="h-6 w-6 text-primary" />
              <h2 className="text-2xl font-bold text-primary">
                {tDeleteAccount('notLoggedIn.title')}
              </h2>
            </div>
            <p className="text-gray-700 mb-6 text-lg">
              {tDeleteAccount('notLoggedIn.description')}
            </p>
            <Link
              href={`${buildAuthEntryPath(locale, 'sign-in', `/${locale}/privacy-policy/delete-account`)}&auth_mode=sign-in`}
              className="btn btn-primary mb-6"
            >
              {tDeleteAccount('notLoggedIn.signIn')}
            </Link>

            <div className="bg-base-100 border border-base-300 rounded-lg p-6 mb-6">
              <div className="flex items-center gap-2 mb-4">
                <Settings className="h-5 w-5 text-primary" />
                <h3 className="text-lg font-semibold text-primary">
                  {tDeleteAccount('notLoggedIn.steps.title')}
                </h3>
              </div>
              <ol className="list-decimal list-inside space-y-3 text-gray-700">
                <li className="pl-2">
                  {tDeleteAccount('notLoggedIn.steps.step1', {
                    deleteButton: tDeleteAccount('loggedIn.deleteButton'),
                  })}
                </li>
                <li className="pl-2">
                  {tDeleteAccount('notLoggedIn.steps.step2', {
                    confirmButton: tDeleteAccount('confirmation.confirmDelete'),
                  })}
                </li>
              </ol>
            </div>

            <p className="text-gray-700 mb-6">
              {tDeleteAccount.rich('notLoggedIn.contact', {
                email: () => (
                  <a href="mailto:dpo@mythoria.pt" className="link link-primary">
                    dpo@mythoria.pt
                  </a>
                ),
              })}
            </p>

            <div className="alert alert-warning">
              <AlertTriangle className="h-5 w-5" />
              <div>
                <h4 className="font-bold">{tDeleteAccount('warning.title')}</h4>
                <div className="text-sm">{tDeleteAccount('warning.description')}</div>
              </div>
            </div>
          </div>
        ) : (
          // Delete account form for logged users
          <div className="bg-white shadow-xl rounded-lg p-8 mb-8">
            <div className="flex items-center gap-3 mb-6">
              <Trash2 className="h-6 w-6 text-error" />
              <h2 className="text-2xl font-bold text-error">{tDeleteAccount('loggedIn.title')}</h2>
            </div>
            <p className="text-gray-700 mb-8 text-lg">{tDeleteAccount('loggedIn.description')}</p>

            {/* Warning Alert */}
            <div className="alert alert-warning mb-6">
              <AlertTriangle className="h-5 w-5" />
              <div>
                <h4 className="font-bold">{tDeleteAccount('warning.title')}</h4>
                <div className="text-sm">{tDeleteAccount('warning.description')}</div>
              </div>
            </div>

            {/* Consequences */}
            <div className="alert alert-error mb-8">
              <AlertTriangle className="h-5 w-5" />
              <div className="w-full">
                <h4 className="font-bold mb-3">{tDeleteAccount('loggedIn.consequences.title')}</h4>
                <ul className="space-y-2 text-sm">
                  <li className="flex items-start gap-2">
                    <span className="w-2 h-2 bg-current rounded-full mt-2 flex-shrink-0"></span>
                    {tDeleteAccount('loggedIn.consequences.item1')}
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="w-2 h-2 bg-current rounded-full mt-2 flex-shrink-0"></span>
                    {tDeleteAccount('loggedIn.consequences.item2')}
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="w-2 h-2 bg-current rounded-full mt-2 flex-shrink-0"></span>
                    {tDeleteAccount('loggedIn.consequences.item3')}
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="w-2 h-2 bg-current rounded-full mt-2 flex-shrink-0"></span>
                    {tDeleteAccount('loggedIn.consequences.item4')}
                  </li>
                </ul>
              </div>
            </div>

            <button
              onClick={reviewClosure}
              disabled={loading}
              className="btn btn-error btn-lg w-full"
            >
              <Trash2 className="h-5 w-5" />
              {tDeleteAccount('loggedIn.deleteButton')}
            </button>

            {/* Modal Dialog */}
            {balance !== undefined && (
              <ModalPortal>
                <div className="modal modal-open">
                  <div
                    className="modal-box"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="close-account-title"
                  >
                    <h3 id="close-account-title" className="font-bold text-lg text-error mb-4">
                      {tDeleteAccount('confirmation.title')}
                    </h3>
                    <p className="text-gray-700 mb-6">
                      {tDeleteAccount('confirmation.description')}
                    </p>

                    {balance > 0 && (
                      <label className="alert alert-warning mb-5 flex items-start">
                        <input
                          type="checkbox"
                          className="checkbox"
                          checked={confirmed}
                          onChange={(e) => setConfirmed(e.target.checked)}
                        />
                        <span>
                          {tDeleteAccount('confirmation.forfeit', {
                            amount: formatEuros(balance, locale),
                          })}
                        </span>
                      </label>
                    )}
                    {balance > 0 && (
                      <p className="mb-5 text-sm">
                        {tDeleteAccount('legal.description')}{' '}
                        <a href="mailto:support@mythoria.pt" className="link link-primary">
                          support@mythoria.pt
                        </a>
                      </p>
                    )}
                    <div className="form-control mb-6">
                      <label className="label" htmlFor="closure-email">
                        <span className="label-text font-medium">
                          {tDeleteAccount('confirmation.emailLabel')}
                        </span>
                      </label>
                      <input
                        id="closure-email"
                        type="email"
                        value={emailConfirmation}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setEmailConfirmation(e.target.value)
                        }
                        placeholder={user.primaryEmailAddress?.emailAddress}
                        className="input input-bordered w-full"
                      />
                      {emailConfirmation && !isEmailValid && (
                        <label className="label">
                          <span className="label-text-alt text-error break-words">
                            {tDeleteAccount('confirmation.emailMismatch')}
                          </span>
                        </label>
                      )}
                    </div>

                    <div className="modal-action">
                      <button
                        onClick={() => {
                          setReview(undefined);
                          setEmailConfirmation('');
                        }}
                        disabled={isDeleting}
                        className="btn btn-ghost"
                      >
                        {tDeleteAccount('confirmation.cancel')}
                      </button>
                      <button
                        onClick={handleDeleteAccount}
                        disabled={!isEmailValid || isDeleting || (balance > 0 && !confirmed)}
                        className="btn btn-error"
                      >
                        {isDeleting ? (
                          <>
                            <span className="loading loading-spinner loading-sm"></span>
                            {tDeleteAccount('confirmation.deleting')}
                          </>
                        ) : (
                          <>
                            <Trash2 className="h-4 w-4" />
                            {tDeleteAccount('confirmation.confirmDelete')}
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </ModalPortal>
            )}
          </div>
        )}

        {/* Legal compliance information */}
        <div className="bg-white shadow-xl rounded-lg p-8">
          <h2 className="text-xl font-bold text-primary mb-4">{tDeleteAccount('legal.title')}</h2>
          <p className="text-gray-600 leading-relaxed">{tDeleteAccount('legal.description')}</p>
        </div>
      </div>
    </div>
  );
}
