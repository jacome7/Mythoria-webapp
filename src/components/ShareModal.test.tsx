import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const trackOpenAiAdsEventMock = jest.fn();
const getStoredConsentMock = jest.fn();

jest.mock('next-intl', () => ({
  useLocale: () => 'en-US',
  useTranslations: () => (key: string) => key,
}));
jest.mock('@/lib/analytics/receipt-client', () => ({
  ensureAnalyticsAttributionReceipt: jest.fn().mockResolvedValue(true),
}));
jest.mock('@/lib/consent', () => ({
  CONSENT_UPDATED_EVENT: 'mythoria:consent-updated',
  getStoredConsent: () => getStoredConsentMock(),
}));
jest.mock('@/lib/openai-ads/pixel', () => ({
  trackOpenAiAdsEvent: (...args: unknown[]) => trackOpenAiAdsEventMock(...args),
}));

import ShareModal from './ShareModal';

function shareActions() {
  return (global.fetch as jest.Mock).mock.calls
    .filter(([, init]) => init?.method === 'PATCH')
    .map(([, init]) => JSON.parse(init.body));
}

describe('ShareModal', () => {
  const storyRef = 'a1b2c3d4e5f6';

  beforeEach(() => {
    jest.clearAllMocks();
    getStoredConsentMock.mockReturnValue({ timestamp: 1, state: { analytics_storage: 'granted' } });
    global.fetch = jest.fn(async () =>
      Response.json({
        success: true,
        canManagePrivateLinks: false,
        shareLinks: [],
        storyRef,
      }),
    );
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: jest.fn().mockResolvedValue(undefined) },
    });
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    window.open = jest.fn(() => ({ location: { replace: jest.fn() } }) as unknown as Window);
  });

  function renderPublicModal() {
    return render(
      <ShareModal
        isOpen
        onClose={jest.fn()}
        storyId="00000000-0000-4000-8000-000000000001"
        storyTitle="A private title that must not be tracked"
        isPublic
        slug="safe-public-slug"
      />,
    );
  }

  it('records copy only after clipboard success and uses the opaque public campaign URL', async () => {
    renderPublicModal();
    const copy = await screen.findByRole('button', { name: 'copy' });
    await screen.findByDisplayValue(/utm_source=copy_link/);
    fireEvent.click(copy);

    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      expect.stringContaining('utm_source=copy_link'),
    );
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining(storyRef));
    await waitFor(() =>
      expect(shareActions()).toEqual([
        expect.objectContaining({
          method: 'copy_link',
          scope: 'public',
          actionId: expect.any(String),
        }),
      ]),
    );
    expect(JSON.stringify(shareActions())).not.toContain('00000000-0000-4000-8000-000000000001');
    expect(JSON.stringify(shareActions())).not.toContain('A private title');
  });

  it.each(['whatsapp', 'facebook', 'email'] as const)(
    'records an explicit %s launch',
    async (method) => {
      renderPublicModal();
      const button = await screen.findByRole('button', { name: method });
      await screen.findByDisplayValue(/utm_source=copy_link/);
      fireEvent.click(button);

      expect(window.open).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(shareActions()).toEqual([expect.objectContaining({ method })]));
    },
  );

  it('records native sharing only when the browser handoff resolves', async () => {
    const nativeShare = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: nativeShare });
    renderPublicModal();
    const button = await screen.findByRole('button', { name: 'more' });
    await screen.findByDisplayValue(/utm_source=copy_link/);
    fireEvent.click(button);

    await waitFor(() => expect(nativeShare).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(shareActions()).toEqual([expect.objectContaining({ method: 'native_share' })]),
    );
  });

  it('records the fallback copy when the native share sheet is unavailable', async () => {
    renderPublicModal();
    await screen.findByDisplayValue(/utm_source=copy_link/);
    fireEvent.click(screen.getByRole('button', { name: 'more' }));
    await waitFor(() =>
      expect(shareActions()).toEqual([expect.objectContaining({ method: 'copy_link' })]),
    );
  });

  it('ignores a blocked social popup', async () => {
    window.open = jest.fn(() => null);
    renderPublicModal();
    await screen.findByDisplayValue(/utm_source=copy_link/);
    fireEvent.click(screen.getByRole('button', { name: 'facebook' }));
    expect(window.open).toHaveBeenCalled();
    expect(shareActions()).toEqual([]);
  });

  it('copies an ordinary public link with no analytics consent', async () => {
    getStoredConsentMock.mockReturnValue(null);
    renderPublicModal();
    fireEvent.click(screen.getByRole('button', { name: 'copy' }));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        expect.stringMatching(/\/p\/safe-public-slug$/),
      ),
    );
    expect(shareActions()).toEqual([]);
  });

  it('tags a generated private edit link with its private scope', async () => {
    global.fetch = jest.fn((_, init?: RequestInit) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            init?.method === 'POST'
              ? {
                  success: true,
                  linkType: 'private',
                  url: '/s/00000000-0000-4000-8000-000000000001/edit',
                  storyRef,
                  accessLevel: 'edit',
                  message: 'Created',
                }
              : { success: true, storyRef },
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    render(
      <ShareModal
        isOpen
        onClose={jest.fn()}
        storyId="00000000-0000-4000-8000-000000000001"
        storyTitle="Private story"
      />,
    );
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'generateLink' }));

    const whatsapp = await screen.findByRole('button', { name: 'whatsapp' });
    await waitFor(() => expect(whatsapp).toBeEnabled());
    fireEvent.click(whatsapp);

    const popup = (window.open as jest.Mock).mock.results[0].value;
    expect(decodeURIComponent(popup.location.replace.mock.calls[0][0])).toContain(
      'utm_content=private_edit',
    );
    expect(popup.opener).toBeNull();
    await waitFor(() =>
      expect(shareActions()).toEqual([
        expect.objectContaining({ method: 'whatsapp', scope: 'private_edit' }),
      ]),
    );
  });

  it('does not record a cancelled native share or a failed clipboard write', async () => {
    const cancelledShare = jest.fn().mockRejectedValue(new DOMException('Cancelled', 'AbortError'));
    Object.defineProperty(navigator, 'share', { configurable: true, value: cancelledShare });
    (navigator.clipboard.writeText as jest.Mock).mockRejectedValueOnce(new Error('blocked'));
    renderPublicModal();
    const more = await screen.findByRole('button', { name: 'more' });
    const copy = await screen.findByRole('button', { name: 'copy' });
    await waitFor(() => expect(more).toBeEnabled());
    fireEvent.click(more);
    fireEvent.click(copy);

    await waitFor(() => expect(cancelledShare).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1));
    expect(shareActions()).toEqual([]);
  });

  describe('private link management', () => {
    const storyId = '00000000-0000-4000-8000-000000000001';
    const viewLink = {
      id: '00000000-0000-4000-8000-000001234567',
      accessLevel: 'view',
      expiresAt: '2027-01-30T12:00:00.000Z',
    };
    const editLink = {
      id: '00000000-0000-4000-8000-000002345678',
      accessLevel: 'edit',
      expiresAt: '2027-01-30T12:00:00.000Z',
    };

    beforeEach(() => {
      getStoredConsentMock.mockReturnValue(null);
      jest.spyOn(window, 'confirm').mockReturnValue(true);
    });

    afterEach(() => jest.restoreAllMocks());

    function renderPrivateModal() {
      return render(
        <ShareModal isOpen onClose={jest.fn()} storyId={storyId} storyTitle="A private story" />,
      );
    }

    it('does not show private link controls when the API denies management access', async () => {
      global.fetch = jest.fn(async () => Response.json({ error: 'Forbidden' }, { status: 404 }));

      await act(async () => {
        renderPrivateModal();
      });

      expect(screen.queryByRole('button', { name: 'management.title' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'generateLink' })).toBeVisible();
    });

    it('shows permissions and expiry without displaying full tokens, then deactivates the selected link', async () => {
      let shareLinks = [viewLink, editLink];
      global.fetch = jest.fn(async (_url, init?: RequestInit) => {
        if (init?.method === 'DELETE') {
          expect(JSON.parse(String(init.body))).toEqual({ linkId: viewLink.id });
          shareLinks = [editLink];
          return Response.json({ success: true });
        }
        return Response.json({ canManagePrivateLinks: true, shareLinks });
      });
      const { baseElement } = renderPrivateModal();

      fireEvent.click(await screen.findByRole('button', { name: 'management.title' }));

      expect(screen.getByText('management.view')).toBeVisible();
      expect(screen.getByText('management.edit')).toBeVisible();
      expect(screen.getAllByText('management.expires')).toHaveLength(2);
      expect(baseElement.innerHTML).not.toContain(viewLink.id);
      expect(baseElement.innerHTML).not.toContain(editLink.id);

      fireEvent.click(screen.getAllByRole('button', { name: 'management.deactivateLink' })[0]);
      await screen.findByRole('status', { name: '' });

      expect(fetch).toHaveBeenCalledWith(
        `/api/stories/${storyId}/share`,
        expect.objectContaining({ method: 'DELETE' }),
      );
      expect(screen.queryByText('management.view')).not.toBeInTheDocument();
      expect(screen.getByText('management.edit')).toBeVisible();
      expect(screen.getByText('management.deactivated')).toBeVisible();
      expect(shareActions()).toEqual([]);
      expect(trackOpenAiAdsEventMock).not.toHaveBeenCalled();
    });

    it('keeps the link visible after a failed deactivation', async () => {
      global.fetch = jest.fn(async (_url, init?: RequestInit) =>
        init?.method === 'DELETE'
          ? Response.json({ success: false }, { status: 500 })
          : Response.json({ canManagePrivateLinks: true, shareLinks: [viewLink] }),
      );
      renderPrivateModal();
      fireEvent.click(await screen.findByRole('button', { name: 'management.title' }));
      fireEvent.click(screen.getByRole('button', { name: 'management.deactivateLink' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('management.revokeError');
      expect(screen.getByText('management.view')).toBeVisible();
      expect(screen.getByRole('button', { name: 'management.deactivateLink' })).toBeEnabled();
    });
  });

  describe('link creation and visibility', () => {
    const storyId = '00000000-0000-4000-8000-000000000001';

    function mockSharePost(postBody: Record<string, unknown>) {
      global.fetch = jest.fn((_, init?: RequestInit) =>
        Promise.resolve(
          new Response(
            JSON.stringify(init?.method === 'POST' ? postBody : { success: true, storyRef }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        ),
      );
    }

    function renderPrivateModal(isPublic = false) {
      return render(
        <ShareModal
          isOpen
          onClose={jest.fn()}
          storyId={storyId}
          storyTitle="Story"
          isPublic={isPublic}
          slug={isPublic ? 'safe-public-slug' : undefined}
        />,
      );
    }

    it('creates a private link without recording a share action', async () => {
      mockSharePost({
        success: true,
        linkType: 'private',
        url: '/s/link-123',
        token: 'link-123',
        accessLevel: 'view',
        storyRef,
        message: 'Created',
        adEventId: 'share_link-123',
      });
      renderPrivateModal();
      fireEvent.click(screen.getByRole('button', { name: 'generateLink' }));

      await screen.findByText('Created');
      expect(shareActions()).toEqual([]);
      expect(trackOpenAiAdsEventMock).not.toHaveBeenCalled();
    });

    it('publishes the story without recording a share action', async () => {
      mockSharePost({
        success: true,
        linkType: 'public',
        url: '/p/slug',
        storyRef,
        message: 'Public',
        adEventId: `share_${storyId}-public`,
      });
      renderPrivateModal();
      fireEvent.click(screen.getAllByRole('checkbox')[1]);
      fireEvent.click(screen.getByRole('button', { name: 'generateLink' }));

      await screen.findByText('Public');
      expect(shareActions()).toEqual([]);
      expect(trackOpenAiAdsEventMock).not.toHaveBeenCalled();
    });

    it('does not fire without a server event id', async () => {
      mockSharePost({
        success: true,
        linkType: 'private',
        url: '/s/link-123',
        token: 'link-123',
        accessLevel: 'view',
        storyRef,
        message: 'Created',
      });
      renderPrivateModal();
      fireEvent.click(screen.getByRole('button', { name: 'generateLink' }));

      await screen.findByText('Created');
      expect(trackOpenAiAdsEventMock).not.toHaveBeenCalled();
    });

    it('does not fire when a public story is made private', async () => {
      mockSharePost({
        success: true,
        linkType: 'private',
        url: '',
        storyRef,
        message: 'Now private',
        adEventId: 'share_should-not-fire',
      });
      renderPrivateModal(true);
      fireEvent.click(screen.getByRole('checkbox'));
      fireEvent.click(screen.getByRole('button', { name: 'makePrivate' }));

      await waitFor(() =>
        expect(
          (global.fetch as jest.Mock).mock.calls.some(([, init]) => init?.method === 'POST'),
        ).toBe(true),
      );
      await screen.findByText('Now private');
      expect(trackOpenAiAdsEventMock).not.toHaveBeenCalled();
    });
  });
});
