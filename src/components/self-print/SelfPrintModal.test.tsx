import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { SelfPrintModal } from './SelfPrintModal';
import { completeCheckout } from '@/components/direct-payments/complete-checkout';
import { loadCheckout } from '@/components/direct-payments/checkout-client';

const mockTrackOpenAiAdsEvent = jest.fn();
jest.mock('@/lib/openai-ads/pixel', () => ({
  trackOpenAiAdsEvent: (...args: unknown[]) => mockTrackOpenAiAdsEvent(...args),
}));
jest.mock('next-intl', () => {
  const translate = Object.assign((key: string) => key, { rich: (key: string) => key });
  return { useLocale: () => 'en-US', useTranslations: () => translate };
});
jest.mock('@/i18n/routing', () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
jest.mock('@/lib/analytics', () => ({
  getGoogleAnalyticsContext: jest.fn().mockResolvedValue(undefined),
  trackPaidAction: jest.fn(),
}));

const originalFetch = global.fetch;

function mockFetch(selfPrintBody: Record<string, unknown>, purchase: unknown = null) {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/direct-payments/quote')
      return {
        ok: true,
        json: async () => ({
          priceCents: 400,
          walletCents: 400,
          stripeCents: 0,
          balanceCents: 400,
          isFree: false,
        }),
      };
    if (url === '/api/direct-payments/checkout')
      return {
        ok: true,
        json: async () => ({
          // JSDOM can follow an in-document redirect while the test completes checkout explicitly.
          checkoutUrl: '#payment-return',
          order: {
            id: 'order-1',
            requestKey: JSON.parse(String(init?.body)).requestKey,
            product: 'self_print',
            targetId: 'story-1',
            status: 'ready',
          },
        }),
      };
    if (url === '/api/auth/me') return { ok: true, json: async () => ({ email: 'a@b.test' }) };
    if (url === '/api/stories/story-1/self-print') {
      return {
        ok: true,
        status: 200,
        json: async () => (init?.method === 'POST' ? selfPrintBody : { purchase }),
      };
    }
    throw new Error(`Unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
}

const success = {
  success: true,
  storyId: 'story-1',
  workflowId: 'run-9',
  executionId: 'exec-1',

  recipients: ['a@b.test'],
};

async function submit() {
  render(<SelfPrintModal isOpen storyId="story-1" storyTitle="Story" onClose={jest.fn()} />);
  const confirm = await screen.findByRole('button', { name: 'useBalance' });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(
      jest.mocked(fetch).mock.calls.some(([url]) => url === '/api/direct-payments/checkout'),
    ).toBe(true),
  );
  const request = jest
    .mocked(fetch)
    .mock.calls.find(([url]) => url === '/api/direct-payments/checkout');
  const key = JSON.parse(String(request?.[1]?.body)).requestKey;
  await waitFor(() => expect(loadCheckout(key)?.orderId).toBe('order-1'));
  expect(window.location.hash).toBe('#payment-return');
  expect(mockTrackOpenAiAdsEvent).not.toHaveBeenCalled();
  await completeCheckout(loadCheckout(key)!, 'order-1');
}

beforeEach(() => mockTrackOpenAiAdsEvent.mockReset());
afterEach(() => {
  window.history.replaceState(null, '', '/');
  sessionStorage.clear();
  localStorage.clear();
  global.fetch = originalFetch;
});

it('sends self_print_requested with the server event id on success', async () => {
  mockFetch({ ...success, adEventId: 'self_print_run-9' });
  await submit();

  await waitFor(() => expect(mockTrackOpenAiAdsEvent).toHaveBeenCalledTimes(1));
  expect(mockTrackOpenAiAdsEvent).toHaveBeenCalledWith({
    eventType: 'custom',
    customEventName: 'self_print_requested',
    eventId: 'self_print_run-9',
    data: {
      type: 'custom',
      contents: [
        { id: 'self_print', name: 'Self-print PDF', content_type: 'service', quantity: 1 },
      ],
    },
  });
});

it('does not send self_print_requested without a server event id', async () => {
  mockFetch(success);
  await submit();

  expect(mockTrackOpenAiAdsEvent).not.toHaveBeenCalled();
});

it('offers the existing purchase before making a new PDF request', async () => {
  mockFetch(success, { status: 'completed', runId: 'original' });
  render(<SelfPrintModal isOpen storyId="story-1" storyTitle="Story" onClose={jest.fn()} />);

  await screen.findByText('recovery.open');
  expect(screen.queryByRole('button', { name: 'useBalance' })).not.toBeInTheDocument();
  expect(
    jest.mocked(fetch).mock.calls.some(([url]) => url === '/api/direct-payments/checkout'),
  ).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'recovery.newOrder' }));
  expect(screen.getByRole('button', { name: 'useBalance' })).toBeEnabled();
});
