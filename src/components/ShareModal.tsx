'use client';

import { CONSENT_UPDATED_EVENT, getStoredConsent } from '@/lib/consent';
import ModalPortal from '@/components/ModalPortal';
import { useEffect, useId, useState } from 'react';
import { Check, Copy, Globe, Info, Lock, Mail, Share2, Users, X } from 'lucide-react';
import { FaFacebook, FaWhatsapp } from 'react-icons/fa';
import { useLocale, useTranslations } from 'next-intl';
import { ensureAnalyticsAttributionReceipt } from '@/lib/analytics/receipt-client';
import {
  buildStoryShareUrl,
  type StoryShareContext,
  type StoryShareMethod,
  type StoryShareScope,
} from '@/lib/analytics/story-share';

interface ShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  storyId: string;
  storyTitle: string;
  isPublic?: boolean;
  slug?: string;
  viewOnly?: boolean;
  onShareSuccess?: (shareData: ShareData) => void;
}

interface ShareData {
  success: boolean;
  linkType: 'private' | 'public';
  url: string;
  storyRef?: string;
  token?: string;
  accessLevel?: 'view' | 'edit';
  expiresAt?: string;
  message: string;
}

interface PrivateShareLink {
  id: string;
  accessLevel: 'view' | 'edit';
  expiresAt: string;
}

interface ShareSettings {
  canManagePrivateLinks: boolean;
  shareLinks: PrivateShareLink[];
  storyRef?: string;
}

function scopeForShare(
  shareData: ShareData | null,
  isPublic: boolean,
): StoryShareScope | undefined {
  if (shareData?.linkType === 'public' || (!shareData && isPublic)) return 'public';
  if (shareData?.linkType === 'private') {
    return shareData.accessLevel === 'edit' ? 'private_edit' : 'private_view';
  }
  return undefined;
}

export default function ShareModal({
  isOpen,
  onClose,
  storyId,
  storyTitle,
  isPublic = false,
  slug,
  viewOnly = false,
  onShareSuccess,
}: ShareModalProps) {
  const locale = useLocale();
  const tCommonShareModal = useTranslations('ShareModal');
  const tActions = useTranslations('Actions');
  const [allowEdit, setAllowEdit] = useState(false);
  const [makePublic, setMakePublic] = useState(isPublic);
  const [loading, setLoading] = useState(false);
  const [shareData, setShareData] = useState<ShareData | null>(null);
  const [storyRef, setStoryRef] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [settings, setSettings] = useState<{ storyId: string; data: ShareSettings }>();
  const [managementOpen, setManagementOpen] = useState(false);
  const [settingsError, setSettingsError] = useState(false);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [revoking, setRevoking] = useState(false);
  const [revokeStatus, setRevokeStatus] = useState<'success' | 'error'>();
  const managementId = useId();
  const endpoint = `/api/stories/${storyId}/share`;

  useEffect(() => {
    setStoryRef(undefined);
  }, [storyId]);

  const [analyticsGranted, setAnalyticsGranted] = useState(false);
  useEffect(() => {
    const update = () => {
      const granted = getStoredConsent()?.state.analytics_storage === 'granted';
      setAnalyticsGranted(granted);
      if (!granted) {
        setStoryRef(undefined);
        setShareData((current) =>
          current?.storyRef ? { ...current, storyRef: undefined } : current,
        );
      }
    };
    update();
    window.addEventListener(CONSENT_UPDATED_EVENT, update);
    return () => window.removeEventListener(CONSENT_UPDATED_EVENT, update);
  }, []);

  useEffect(() => {
    if (!isOpen || !storyId) return;

    const controller = new AbortController();
    void fetch(endpoint, { cache: 'no-store', signal: controller.signal })
      .then(async (response): Promise<ShareSettings> => {
        if ([401, 403, 404].includes(response.status)) {
          return { canManagePrivateLinks: false, shareLinks: [] };
        }
        if (!response.ok) throw new Error('Share settings request failed');
        return (await response.json()) as ShareSettings;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setSettings({ storyId, data });
        setSettingsError(false);
        if (analyticsGranted) setStoryRef(data.storyRef);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSettingsError(true);
      });
    return () => controller.abort();
  }, [analyticsGranted, endpoint, isOpen, settingsVersion, storyId]);

  if (!isOpen) return null;

  const isCurrentlyPublic = isPublic && slug;
  const currentStoryRef = shareData?.storyRef || storyRef;
  const scope = scopeForShare(shareData, Boolean(isCurrentlyPublic));
  const basePath = shareData?.url || (isCurrentlyPublic ? `/p/${slug}` : '');
  const currentSettings = settings?.storyId === storyId ? settings.data : undefined;
  const linkExpiryFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const getFullUrl = (path: string) => `${window.location.origin}/${locale}${path}`;
  const contextFor = (method: StoryShareMethod): StoryShareContext | undefined =>
    getStoredConsent()?.state.analytics_storage === 'granted' && currentStoryRef && scope
      ? { itemId: currentStoryRef, method, scope }
      : undefined;
  const taggedUrl = (method: StoryShareMethod): string | undefined => {
    const context = contextFor(method);
    if (!basePath) return;
    const url = getFullUrl(basePath);
    return context ? buildStoryShareUrl(url, context) : url;
  };
  const recordShare = async (context: StoryShareContext | undefined, grant: number | undefined) => {
    if (!context || grant === undefined) return;
    const sameGrant = () => {
      const consent = getStoredConsent();
      return consent?.timestamp === grant && consent.state.analytics_storage === 'granted';
    };
    try {
      if (!sameGrant() || !(await ensureAnalyticsAttributionReceipt()) || !sameGrant()) return;
      await fetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actionId: crypto.randomUUID(),
          method: context.method,
          scope: context.scope,
        }),
        keepalive: true,
        referrerPolicy: 'no-referrer',
      });
    } catch {
      // Analytics availability must not affect the share action.
    }
  };

  const handleCreateShareLink = async () => {
    if (!storyId || storyId === 'undefined') {
      alert(tCommonShareModal('alerts.invalidStoryId'));
      return;
    }

    setLoading(true);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowEdit: !viewOnly && allowEdit, makePublic, expiresInDays: 30 }),
      });
      const data = (await response.json().catch(() => undefined)) as ShareData | undefined;
      if (!response.ok || !data?.success) throw new Error('Share link creation failed');

      setShareData(data);
      setStoryRef(data.storyRef);
      if (data.token) setSettingsVersion((version) => version + 1);
      onShareSuccess?.(data);
    } catch {
      alert(tCommonShareModal('errors.shareLinkCreationFailed'));
    } finally {
      setLoading(false);
    }
  };

  const copyToClipboard = async (url: string | undefined) => {
    const context = contextFor('copy_link');
    const grant = getStoredConsent()?.timestamp;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      void recordShare(context, grant);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      // A rejected clipboard operation is not a successful share handoff.
    }
  };

  const handleNativeShare = async () => {
    const url = taggedUrl('native_share');
    const context = contextFor('native_share');
    const grant = getStoredConsent()?.timestamp;
    if (!url) return;

    if (!navigator.share) {
      await copyToClipboard(taggedUrl('copy_link'));
      return;
    }

    try {
      await navigator.share({
        title: storyTitle,
        text: tCommonShareModal('shareMessages.checkOut', { storyTitle }),
        url,
      });
      void recordShare(context, grant);
    } catch {
      // Browsers expose cancellation and failure through the same rejection path.
    }
  };

  const launchShare = (method: Exclude<StoryShareMethod, 'copy_link' | 'native_share'>) => {
    const url = taggedUrl(method);
    const context = contextFor(method);
    const grant = getStoredConsent()?.timestamp;
    if (!url) return;

    const message = tCommonShareModal('shareMessages.checkOut', { storyTitle });
    const destination =
      method === 'whatsapp'
        ? `https://wa.me/?text=${encodeURIComponent(`${message} ${url}`)}`
        : method === 'facebook'
          ? `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`
          : `mailto:?subject=${encodeURIComponent(
              tCommonShareModal('shareMessages.emailSubject', { storyTitle }),
            )}&body=${encodeURIComponent(tCommonShareModal('shareMessages.emailBody', { storyTitle, url }))}`;
    try {
      if (method === 'email') {
        // The browser does not report whether a mail application handles the protocol.
        window.open(destination, '_self', 'noopener,noreferrer');
      } else {
        // Asking for noopener in window.open makes its return value null even on success.
        const popup = window.open('', '_blank');
        if (!popup) return;
        popup.opener = null;
        popup.location.replace(destination);
      }
      void recordShare(context, grant);
    } catch {
      // The launch failed before the browser could hand off to the share destination.
    }
  };

  const reset = () => {
    setShareData(null);
    setAllowEdit(false);
    setMakePublic(isPublic);
    setCopied(false);
  };

  const handleClose = () => {
    reset();
    setSettings(undefined);
    setSettingsError(false);
    setManagementOpen(false);
    setRevokeStatus(undefined);
    onClose();
  };

  const deactivatePrivateLink = async (id: string) => {
    if (!window.confirm(tCommonShareModal('management.confirmDeactivate'))) return;

    setRevoking(true);
    setRevokeStatus(undefined);
    try {
      const response = await fetch(endpoint, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ linkId: id }),
      });
      if (!response.ok) throw new Error('Deactivation failed');

      setSettings((current) =>
        current?.storyId === storyId
          ? {
              storyId,
              data: {
                ...current.data,
                shareLinks: current.data.shareLinks.filter((link) => link.id !== id),
              },
            }
          : current,
      );
      setShareData((current) => (current?.token === id ? null : current));
      setRevokeStatus('success');
      setSettingsVersion((version) => version + 1);
    } catch {
      setRevokeStatus('error');
    } finally {
      setRevoking(false);
    }
  };

  const shareOptions = (copyUrl: string | undefined) => (
    <div className="space-y-3">
      <h4 className="font-medium text-center">{tCommonShareModal('shareVia')}</h4>
      <div className="grid grid-cols-2 gap-3">
        <button
          onClick={() => launchShare('whatsapp')}
          disabled={!taggedUrl('whatsapp')}
          className="btn btn-outline btn-sm flex items-center gap-2"
        >
          <FaWhatsapp className="text-green-600" />
          {tCommonShareModal('whatsapp')}
        </button>
        <button
          onClick={() => launchShare('facebook')}
          disabled={!taggedUrl('facebook')}
          className="btn btn-outline btn-sm flex items-center gap-2"
        >
          <FaFacebook className="text-blue-600" />
          {tCommonShareModal('facebook')}
        </button>
        <button
          onClick={() => launchShare('email')}
          disabled={!taggedUrl('email')}
          className="btn btn-outline btn-sm flex items-center gap-2"
        >
          <Mail />
          {tCommonShareModal('email')}
        </button>
        <button
          onClick={() => void handleNativeShare()}
          disabled={!taggedUrl('native_share')}
          className="btn btn-outline btn-sm flex items-center gap-2"
        >
          <Share2 />
          {tCommonShareModal('more')}
        </button>
      </div>
      {copyUrl && (
        <div className="flex gap-2">
          <input
            type="text"
            value={copyUrl}
            readOnly
            className="flex-1 input input-bordered text-sm"
          />
          <button
            onClick={() => void copyToClipboard(taggedUrl('copy_link'))}
            className="btn btn-outline btn-sm"
          >
            {copied ? <Check className="text-green-600" /> : <Copy />}
            {copied ? tCommonShareModal('copied') : tCommonShareModal('copy')}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <ModalPortal>
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
        <div className="bg-white rounded-lg max-w-md w-full max-h-[90vh] overflow-y-auto">
          <div className="flex items-center justify-between p-6 border-b">
            <div className="flex items-center gap-3">
              <Share2 className="text-primary text-xl" />
              <h2 className="text-xl font-semibold">{tCommonShareModal('title')}</h2>
            </div>
            <button
              onClick={handleClose}
              disabled={revoking}
              aria-label={tActions('close')}
              className="p-1 hover:bg-gray-100 rounded-full transition-colors"
            >
              <X className="text-xl" />
            </button>
          </div>
          <div className="p-6 space-y-6">
            {(currentSettings?.canManagePrivateLinks || settingsError) && (
              <section className="space-y-3">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  aria-expanded={managementOpen}
                  aria-controls={managementId}
                  disabled={revoking}
                  onClick={() => setManagementOpen(!managementOpen)}
                >
                  {tCommonShareModal('management.title')}
                </button>
                <div id={managementId} hidden={!managementOpen} className="space-y-3">
                  {settingsError ? (
                    <div className="space-y-2">
                      <p role="alert" className="text-sm text-error">
                        {tCommonShareModal('management.loadError')}
                      </p>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => setSettingsVersion((version) => version + 1)}
                      >
                        {tCommonShareModal('management.retry')}
                      </button>
                    </div>
                  ) : currentSettings?.shareLinks.length ? (
                    <ul className="space-y-2">
                      {currentSettings.shareLinks.map((link) => {
                        const ending = link.id.slice(-8);
                        return (
                          <li
                            key={link.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
                          >
                            <div>
                              <p className="font-medium">
                                {tCommonShareModal('management.linkEnding', { ending })}
                              </p>
                              <p>
                                {link.accessLevel === 'edit'
                                  ? tCommonShareModal('management.edit')
                                  : tCommonShareModal('management.view')}
                              </p>
                              <p>
                                {tCommonShareModal('management.expires', {
                                  date: linkExpiryFormat.format(new Date(link.expiresAt)),
                                })}
                              </p>
                            </div>
                            <button
                              type="button"
                              className="btn btn-outline btn-error btn-sm"
                              aria-label={tCommonShareModal('management.deactivateLink', {
                                ending,
                              })}
                              disabled={revoking || loading}
                              onClick={() => void deactivatePrivateLink(link.id)}
                            >
                              {tCommonShareModal('management.deactivate')}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="text-sm">{tCommonShareModal('management.empty')}</p>
                  )}
                  {revokeStatus === 'success' && (
                    <p role="status" className="text-sm">
                      {tCommonShareModal('management.deactivated')}
                    </p>
                  )}
                  {revokeStatus === 'error' && (
                    <p role="alert" className="text-sm text-error">
                      {tCommonShareModal('management.revokeError')}
                    </p>
                  )}
                </div>
              </section>
            )}
            {isCurrentlyPublic && !shareData ? (
              <>
                <div className="bg-green-50 rounded-lg p-4 border border-green-200 space-y-4">
                  <div>
                    <h3 className="font-medium text-green-900 mb-2">
                      {tCommonShareModal('publicStoryTitle')}
                    </h3>
                    <p className="text-sm text-green-700">{tCommonShareModal('publicStoryDesc')}</p>
                  </div>
                  {shareOptions(taggedUrl('copy_link'))}
                </div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-red-100 rounded-lg">
                      <Lock className="text-red-600" />
                    </div>
                    <div>
                      <h4 className="font-medium">{tCommonShareModal('makePrivate')}</h4>
                      <p className="text-sm text-gray-600">
                        {tCommonShareModal('makePrivateDesc')}
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    className="toggle toggle-primary"
                    checked={makePublic}
                    onChange={(event) => setMakePublic(event.target.checked)}
                  />
                </div>
                {!makePublic && (
                  <button
                    onClick={() => void handleCreateShareLink()}
                    disabled={loading || revoking}
                    className="w-full btn btn-primary"
                  >
                    {loading ? (
                      <span className="loading loading-spinner loading-sm" />
                    ) : (
                      <>
                        <Lock />
                        {tCommonShareModal('makePrivate')}
                      </>
                    )}
                  </button>
                )}
              </>
            ) : !shareData ? (
              <>
                <div className="bg-gray-50 rounded-lg p-4">
                  <h3 className="font-medium text-gray-900 mb-1">{storyTitle}</h3>
                  <p className="text-sm text-gray-600">{tCommonShareModal('chooseOptions')}</p>
                </div>
                <div className="space-y-4">
                  {!viewOnly && (
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="p-2 bg-blue-100 rounded-lg">
                          <Users className="text-blue-600" />
                        </div>
                        <div>
                          <h4 className="font-medium">{tCommonShareModal('allowEdit')}</h4>
                          <p className="text-sm text-gray-600">
                            {tCommonShareModal('allowEditDesc')}
                          </p>
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        className="toggle toggle-primary"
                        checked={allowEdit}
                        onChange={(event) => setAllowEdit(event.target.checked)}
                        disabled={makePublic}
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="p-2 bg-green-100 rounded-lg">
                        <Globe className="text-green-600" />
                      </div>
                      <div>
                        <h4 className="font-medium">{tCommonShareModal('makePublic')}</h4>
                        <p className="text-sm text-gray-600">
                          {tCommonShareModal('makePublicDesc')}
                        </p>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      className="toggle toggle-primary"
                      checked={makePublic}
                      onChange={(event) => {
                        setMakePublic(event.target.checked);
                        if (event.target.checked) setAllowEdit(false);
                      }}
                    />
                  </div>
                </div>
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 flex items-start gap-3">
                  <Info className="text-blue-600 mt-0.5 flex-shrink-0" />
                  <div className="text-sm">
                    <p className="font-medium text-blue-900 mb-2">
                      {tCommonShareModal('optionsExplained')}
                    </p>
                    <ul className="space-y-1 text-blue-700">
                      <li>
                        <strong>{tCommonShareModal('privateView')}</strong>
                      </li>
                      <li>
                        <strong>{tCommonShareModal('privateEdit')}</strong>
                      </li>
                      <li>
                        <strong>{tCommonShareModal('publicOption')}</strong>
                      </li>
                    </ul>
                  </div>
                </div>
                <button
                  onClick={() => void handleCreateShareLink()}
                  disabled={loading || revoking}
                  className="w-full btn btn-primary"
                >
                  {loading ? (
                    <span className="loading loading-spinner loading-sm" />
                  ) : (
                    <>
                      <Share2 />
                      {tCommonShareModal('generateLink')}
                    </>
                  )}
                </button>
              </>
            ) : (
              <>
                <div className="text-center space-y-4">
                  <div className="p-4 bg-green-50 border border-green-200 rounded-lg">
                    <Check className="text-green-600 text-2xl mx-auto mb-2" />
                    <p className="text-green-800 font-medium">{shareData.message}</p>
                  </div>
                  {basePath && shareOptions(taggedUrl('copy_link'))}
                  {shareData.linkType === 'private' && (
                    <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 flex items-center gap-2 text-yellow-800 text-sm">
                      <Lock />
                      <span>{tCommonShareModal('privateExpires')}</span>
                    </div>
                  )}
                </div>
                <div className="flex gap-3">
                  <button onClick={reset} className="flex-1 btn btn-outline">
                    {tCommonShareModal('createAnother')}
                  </button>
                  <button
                    onClick={handleClose}
                    disabled={revoking}
                    className="flex-1 btn btn-primary"
                  >
                    {tCommonShareModal('done')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
