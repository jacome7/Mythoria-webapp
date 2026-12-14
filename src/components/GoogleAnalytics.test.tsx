import { act, render } from '@testing-library/react';
import {
  clearConsent,
  consentStateFromPreferences,
  saveConsent,
  updateGoogleConsent,
} from '@/lib/consent';
import GoogleAnalytics from './GoogleAnalytics';
import { getGoogleAnalyticsContext, trackEvent } from '@/lib/analytics';

let mockPathname = '/en-US';
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }));

function setConsent(analytics: boolean) {
  const preferences = { analytics, advertising: false };
  const state = consentStateFromPreferences(preferences);
  saveConsent(state, preferences);
  act(() => updateGoogleConsent(state));
}

describe('Google Analytics audit bootstrap', () => {
  const originalChannel = window.MessageChannel;
  const port = {
    close: jest.fn(),
    postMessage: jest.fn(),
    onmessage: null as null | ((event: { data: unknown }) => void),
  };
  const tag = () => document.getElementById('mythoria-audit-google-tag');
  beforeEach(() => {
    Object.defineProperty(window, 'MessageChannel', {
      configurable: true,
      value: jest.fn(() => ({ port1: port, port2: { close: jest.fn() } })),
    });
    port.postMessage.mockClear();
    mockPathname = '/en-US';
    document.body.dataset.ga4Frame = 'http://localhost:39817';
    window.history.replaceState(null, '', mockPathname);
    process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN = window.location.origin;
    process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID = 'G-TEST123';
    window.gtag = jest.fn();
    clearConsent();
  });
  afterEach(() => {
    Object.defineProperty(window, 'MessageChannel', { configurable: true, value: originalChannel });
    tag()?.remove();
    delete document.body.dataset.ga4Frame;
    delete process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN;
    delete process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID;
    clearConsent();
  });

  it('leaves a private fragment available to the product and leaves the SDK off', () => {
    mockPathname = '/en-US/biographer/invite';
    window.history.replaceState(null, '', mockPathname + '#private-sentinel');
    setConsent(true);
    render(<GoogleAnalytics />);
    expect(window.location.hash).toBe('#private-sentinel');
    expect(tag()).toBeNull();
    expect(window.gtag).not.toHaveBeenCalled();
  });

  it('loads only the isolated audit stream on an eligible route after consent', () => {
    render(<GoogleAnalytics />);
    expect(tag()).toBeNull();
    setConsent(true);
    expect(tag()).toHaveAttribute('src', 'http://localhost:39817/api/analytics/frame');
    expect(tag()).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin');
    expect(tag()).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(window.gtag).not.toHaveBeenCalled();
    port.onmessage?.({ data: { ready: true } });
    window.gtag('event', 'page_view', { page_title: 'Mythoria' });
    expect(port.postMessage).toHaveBeenCalledTimes(1);
    setConsent(false);
    expect(tag()).toBeNull();
    port.onmessage?.({ data: { ready: true } });
    expect(window.gtag).toBeUndefined();
  });

  it('sets the SDK opt-out before further measurements on a sensitive SPA route', () => {
    setConsent(true);
    const { rerender } = render(<GoogleAnalytics />);
    port.onmessage?.({ data: { ready: true } });
    const flags = window as unknown as Record<string, unknown>;
    expect(flags['ga-disable-G-TEST123']).toBe(false);

    mockPathname = '/en-US/sign-in';
    window.history.pushState(null, '', mockPathname + '?return=%2Fen-US%2Fs%2Fprivate-sentinel');
    rerender(<GoogleAnalytics />);
    expect(flags['ga-disable-G-TEST123']).toBe(true);
    expect(tag()).toBeNull();
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  it('rejects a stale bridge and cache before a missed cross-tab signal is reconciled', async () => {
    setConsent(true);
    render(<GoogleAnalytics />);
    const old = tag();
    const oldMessage = port.onmessage!;
    oldMessage({ data: { ready: true } });
    const stale = window.gtag;
    const pending = getGoogleAnalyticsContext(100);
    oldMessage({ data: { key: 1, value: '12345.67890' } });
    oldMessage({ data: { key: 2, value: 1234 } });
    expect(await pending).toMatchObject({ sessionId: 1234 });
    port.postMessage.mockClear();
    clearConsent();
    saveConsent(consentStateFromPreferences({ analytics: true, advertising: false }));
    stale('event', 'page_view', {});
    expect(trackEvent('page_view')).toBe(false);
    expect(await getGoogleAnalyticsContext(1)).toBeUndefined();
    expect(port.postMessage).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('focus'));
    expect(old?.isConnected).toBe(false);
    expect(tag()).toBeTruthy();
    oldMessage({ data: { ready: true } });
    expect(window.gtag).toBeUndefined();
    port.onmessage?.({ data: { ready: true } });
    expect(trackEvent('page_view')).toBe(true);
    clearConsent();
    window.dispatchEvent(new StorageEvent('storage', { key: 'mythoria:consent-change' }));
    expect(tag()).toBeNull();
  });

  it('never grants same-origin document access to a frame', () => {
    document.body.dataset.ga4Frame = window.location.origin;
    setConsent(true);
    render(<GoogleAnalytics />);
    expect(tag()).toBeNull();
  });

  it('never connects an audit browser to the production stream', () => {
    process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID = 'G-86D0QFW197';
    setConsent(true);
    render(<GoogleAnalytics />);
    expect(tag()).toBeNull();
  });
});
