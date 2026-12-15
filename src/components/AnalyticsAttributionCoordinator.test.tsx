import { act, render, waitFor } from '@testing-library/react';
import {
  clearConsent,
  consentStateFromPreferences,
  saveConsent,
  updateGoogleConsent,
} from '@/lib/consent';

const mockCapture = jest.fn().mockResolvedValue(true);
const mockReceiptClear = jest.fn();
const mockGetContext = jest.fn().mockResolvedValue(undefined);
const mockClearContext = jest.fn();
let mockPathname = '/en-US';
let mockUser: { id: string } | null = null;

jest.mock('@clerk/nextjs', () => ({
  useUser: () => ({ isLoaded: true, isSignedIn: Boolean(mockUser), user: mockUser }),
}));
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }));
jest.mock('@/lib/analytics/receipt-client', () => ({
  captureAnalyticsAttribution: (...params: unknown[]) => mockCapture(...params),
  clearAnalyticsAttributionReceipt: () => mockReceiptClear(),
  hasPendingAnalyticsWithdrawal: () => false,
  revokeAnalyticsAttributionReceipt: () =>
    fetch('/api/analytics/attribution/revoke', { method: 'POST', keepalive: true }),
}));
jest.mock('@/lib/analytics', () => ({
  getGoogleAnalyticsContext: (...params: unknown[]) => mockGetContext(...params),
  clearGoogleAnalyticsContextCache: () => mockClearContext(),
}));

import AnalyticsAttributionCoordinator from './AnalyticsAttributionCoordinator';
import { ANALYTICS_TAG_READY_EVENT } from '@/lib/analytics/destinations';

function setConsent(analytics: boolean) {
  const preferences = { analytics, advertising: false };
  const state = consentStateFromPreferences(preferences);
  saveConsent(state, preferences);
  act(() => updateGoogleConsent(state));
}

describe('AnalyticsAttributionCoordinator', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUser = null;
    mockPathname = '/en-US';
    window.history.replaceState(null, '', mockPathname);
    global.fetch = jest.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ linked: true }),
    }));
    clearConsent();
  });

  afterEach(() => clearConsent());

  it.each([
    ['?intent=kids&utm_source=chatgpt&utm_medium=paid&oppref=test&olref=test', '?intent=kids'],
    ['?gad_source=1&gad_campaignid=2&gbraid=test&gclid=test', ''],
    ['?gad_source=1&private=test', '?private=test'],
  ])('cleans ad metadata before a slow capture resolves for %s', async (query, remaining) => {
    setConsent(true);
    window.history.replaceState(null, '', '/en-US' + query);
    render(<AnalyticsAttributionCoordinator />);
    expect(window.location.search).toBe(remaining);
    await waitFor(() => expect(mockCapture).toHaveBeenCalled());
    expect(JSON.stringify(mockCapture.mock.calls)).not.toMatch(/olref|gad_source|gad_campaignid/);
  });

  it('uses a first-party receipt even when GA context is unavailable', async () => {
    setConsent(true);
    render(<AnalyticsAttributionCoordinator />);
    await waitFor(() =>
      expect(mockCapture).toHaveBeenCalledWith({
        analyticsContext: undefined,
        landingPath: '/en-US',
        campaign: {},
      }),
    );
  });

  it('does not observe or replay prior campaign clicks or navigation on a late grant', async () => {
    window.history.replaceState(null, '', '/en-US?utm_source=google&gclid=private-sentinel');
    render(<AnalyticsAttributionCoordinator />);
    expect(mockCapture).not.toHaveBeenCalled();
    setConsent(true);
    await waitFor(() => expect(mockCapture).toHaveBeenCalledTimes(1));
    const [payload] = mockCapture.mock.calls[0];
    expect(payload.campaign).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain('private-sentinel');
  });

  it('never passes a private reader token or campaign details to attribution', async () => {
    mockPathname = '/en-US/s/private-token';
    window.history.replaceState(
      null,
      '',
      `${mockPathname}?utm_source=copy_link&utm_medium=referral&utm_campaign=story_share&utm_id=a1b2c3d4e5f6&utm_content=private_view`,
    );
    setConsent(true);
    render(<AnalyticsAttributionCoordinator />);
    await waitFor(() =>
      expect(mockCapture).toHaveBeenCalledWith({
        analyticsContext: undefined,
        landingPath: '/en-US/s/:token',
        campaign: { utm_campaign: 'story_share' },
      }),
    );
    expect(JSON.stringify(mockCapture.mock.calls)).not.toContain('private-token');
  });

  it('clears cached identity and optional receipt state on revocation', async () => {
    setConsent(true);
    render(<AnalyticsAttributionCoordinator />);
    await waitFor(() => expect(mockCapture).toHaveBeenCalledTimes(1));
    setConsent(false);
    expect(mockReceiptClear).toHaveBeenCalledTimes(1);
    expect(mockClearContext).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      '/api/analytics/attribution/revoke',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('links the first-party receipt to the signed-in author once', async () => {
    mockUser = { id: 'synthetic-clerk-identity' };
    setConsent(true);
    const { rerender } = render(<AnalyticsAttributionCoordinator />);
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith('/api/analytics/attribution/link', {
        method: 'POST',
        keepalive: true,
      }),
    );
    rerender(<AnalyticsAttributionCoordinator />);
    const links = jest
      .mocked(fetch)
      .mock.calls.filter(([url]) => url === '/api/analytics/attribution/link');
    expect(links).toHaveLength(1);
    expect(JSON.stringify(links)).not.toContain('synthetic-clerk-identity');
  });

  it('enriches an existing receipt after tag readiness without replaying campaign data', async () => {
    setConsent(true);
    window.history.replaceState(null, '', '/en-US?utm_source=google');
    render(<AnalyticsAttributionCoordinator />);
    await waitFor(() => expect(mockCapture).toHaveBeenCalledTimes(1));
    mockGetContext.mockResolvedValueOnce({ clientId: '123.456', sessionId: 123 });
    const readsBeforeTagReady = mockGetContext.mock.calls.length;
    act(() => window.dispatchEvent(new Event(ANALYTICS_TAG_READY_EVENT)));
    expect(mockGetContext).toHaveBeenCalledTimes(readsBeforeTagReady);
    await waitFor(() => expect(mockCapture).toHaveBeenCalledTimes(2));
    expect(mockCapture.mock.calls[1][0]).toMatchObject({
      analyticsContext: { clientId: '123.456', sessionId: 123 },
      campaign: undefined,
    });
  });
});
