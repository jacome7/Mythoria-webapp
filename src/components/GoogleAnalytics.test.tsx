import { act, render } from '@testing-library/react';
import {
  clearConsent,
  consentStateFromPreferences,
  saveConsent,
  updateGoogleConsent,
} from '@/lib/consent';
import GoogleAnalytics from './GoogleAnalytics';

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
