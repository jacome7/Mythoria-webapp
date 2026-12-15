import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { isValidElement, type ReactNode } from 'react';
import Step5Page from './page';
import { loadCheckout } from '@/components/direct-payments/checkout-client';
import { fetchStoryData } from '@/lib/story';
import { setCurrentStoryId, setStep1Data } from '@/lib/story-session';

const mockTrackOpenAiAdsEvent = jest.fn();
jest.mock('@/lib/openai-ads/pixel', () => ({
  trackOpenAiAdsEvent: (...args: unknown[]) => mockTrackOpenAiAdsEvent(...args),
}));
jest.mock('@clerk/nextjs', () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) =>
    when === 'signed-in' ? children : null,
  RedirectToSignIn: () => null,
  useAuth: () => ({ isSignedIn: true, userId: 'signed-in-user' }),
}));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(location.search),
}));
jest.mock('next-intl', () => ({
  useLocale: () => 'en-US',
  useTranslations: () => (key: string, values?: { count: number }) =>
    values ? `${key}: ${values.count}` : key,
}));
jest.mock('next/image', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/ProgressIndicator', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/StoryGenerationProgress', () => ({
  __esModule: true,
  default: ({ storyTitle }: { storyTitle?: string }) => (
    <div aria-label={storyTitle}>generation-progress</div>
  ),
}));
jest.mock('@/components/StepNavigation', () => ({
  __esModule: true,
  default: ({
    onNext,
    nextDisabled,
    nextLabel,
  }: {
    onNext?: () => void;
    nextDisabled?: boolean;
    nextLabel?: ReactNode;
  }) => (
    <button type="button" onClick={onNext} disabled={nextDisabled}>
      {isValidElement(nextLabel) ? nextLabel : 'generate'}
    </button>
  ),
}));
jest.mock('@/lib/analytics', () => ({
  getGoogleAnalyticsContext: jest.fn().mockResolvedValue(undefined),
  trackStoryCreation: { stepViewed: jest.fn(), generateClicked: jest.fn() },
}));
jest.mock('@/lib/story', () => ({
  fetchStoryData: jest.fn().mockResolvedValue({
    title: 'Dragon Days',
    storyLanguage: 'pt-PT',
    chapterCount: 6,
    graphicalStyle: 'watercolor',
  }),
}));
jest.mock('@/hooks/useStorySessionGuard', () => ({ useStorySessionGuard: () => 'story-1' }));

const originalFetch = global.fetch;

import { completeCheckout } from '@/components/direct-payments/complete-checkout';
function mockFetch(
  completeBody: Record<string, unknown> = {},
  quote = { priceCents: 500, balanceCents: 480, walletCents: 450, stripeCents: 50, isFree: false },
) {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/direct-payments/quote') return { ok: true, json: async () => quote };
    if (url === '/api/direct-payments/checkout') {
      const input = JSON.parse(String(init?.body));
      return {
        ok: true,
        json: async () => ({
          order: {
            id: 'paid',
            requestKey: input.requestKey,
            status: 'ready',
            product: 'ebook',
            targetId: 'story-1',
          },
        }),
      };
    }
    if (url === '/api/stories/complete') return { ok: true, json: async () => completeBody };
    throw Error('Unexpected request ' + url);
  }) as unknown as typeof fetch;
}
async function generate() {
  render(<Step5Page />);
  const button = await screen.findByRole('button', { name: /useBalance/ });
  fireEvent.click(button);
  await waitFor(() =>
    expect(
      jest.mocked(global.fetch).mock.calls.some(([url]) => url === '/api/direct-payments/checkout'),
    ).toBe(true),
  );
  const request = jest
    .mocked(global.fetch)
    .mock.calls.find(([url]) => url === '/api/direct-payments/checkout');
  const key = JSON.parse(String(request?.[1]?.body)).requestKey;
  await waitFor(() => expect(loadCheckout(key)?.orderId).toBe('paid'));
  expect(mockTrackOpenAiAdsEvent).not.toHaveBeenCalled();
  await completeCheckout(loadCheckout(key)!, 'paid');
}
beforeEach(() => {
  mockTrackOpenAiAdsEvent.mockReset();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  global.fetch = originalFetch;
  history.replaceState(null, '', location.pathname);
  sessionStorage.clear();
  localStorage.clear();
  jest.restoreAllMocks();
});

it('resumes a paid order for the story in the link even when another draft is open', async () => {
  history.replaceState(null, '', '?edit=story-from-order&recoverOrder=order-1');
  global.fetch = jest.fn(async (url: string) => {
    if (url !== '/api/direct-payments/orders/order-1') throw new Error(`Unexpected fetch ${url}`);
    return {
      ok: true,
      json: async () => ({
        order: {
          id: 'order-1',
          requestKey: 'existing-request',
          targetId: 'story-from-order',
          product: 'ebook',
          status: 'ready',
          priceCents: 500,
          stripeCents: 500,
          walletCents: 0,
          isFree: false,
        },
      }),
    };
  }) as unknown as typeof fetch;
  render(<Step5Page />);

  fireEvent.click(await screen.findByRole('button', { name: 'resumeOrder' }));
  await waitFor(() => {
    expect(loadCheckout('existing-request')).toMatchObject({
      orderId: 'order-1',
      action: { storyId: 'story-from-order' },
    });
  });
  expect(fetchStoryData).toHaveBeenLastCalledWith('story-from-order');
  expect(jest.mocked(global.fetch).mock.calls.map(([url]) => url)).toEqual([
    '/api/direct-payments/orders/order-1',
    '/api/direct-payments/orders/order-1',
  ]);
});

it('shows draft, outcomes and the exact payment split including the minimum external charge', async () => {
  mockFetch();
  render(<Step5Page />);

  expect(
    await screen.findByRole('heading', { level: 1, name: 'confirmation.title' }),
  ).toBeVisible();
  expect(screen.getByText('Dragon Days')).toBeVisible();
  expect(screen.getByText('European Portuguese')).toBeVisible();
  expect(screen.getByText('6', { selector: 'dd' })).toBeVisible();
  expect(screen.getByText('watercolor', { selector: 'dd' })).toBeVisible();
  expect(screen.getByRole('heading', { level: 2, name: 'confirmation.nextHeading' })).toBeVisible();
  expect(
    screen.getByRole('heading', { level: 2, name: 'confirmation.outcomesHeading' }),
  ).toBeVisible();
  expect(screen.getAllByRole('listitem')).toHaveLength(7);
  expect(screen.getByText('confirmation.optionalAddOns')).toBeVisible();
  expect(await screen.findByText('€5.00')).toBeVisible();
  expect(screen.getByText('−€4.50')).toBeVisible();
  expect(screen.getByText('€0.50')).toBeVisible();
  expect(screen.getByText('€0.30')).toBeVisible();
  expect(screen.getByRole('button', { name: /payAndGenerate/ })).toBeEnabled();
});

it('shows the direct first-book price without loading the legacy credit balance', async () => {
  global.fetch = jest.fn(async (url: string) => {
    if (url !== '/api/direct-payments/quote') throw new Error(`Unexpected fetch ${url}`);
    return {
      ok: true,
      json: async () => ({
        priceCents: 0,
        walletCents: 0,
        stripeCents: 0,
        balanceCents: 0,
        isFree: true,
      }),
    };
  }) as unknown as typeof fetch;
  render(<Step5Page />);

  expect(await screen.findByText('firstBook')).toBeVisible();
  expect(screen.getAllByText('€0.00')).toHaveLength(3);
  expect(screen.getByRole('button', { name: 'createFree' })).toBeEnabled();
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

it('shows a retry and prevents submission when the quote fails', async () => {
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
  render(<Step5Page />);
  expect(await screen.findByRole('alert')).toHaveTextContent('quoteError');
  expect(screen.getByRole('button', { name: 'retry' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'generateMyStory' })).toBeDisabled();
});
it('shows an already fully covered order with no external charge', async () => {
  mockFetch(
    {},
    { priceCents: 500, balanceCents: 700, walletCents: 500, stripeCents: 0, isFree: false },
  );
  render(<Step5Page />);
  expect(await screen.findByText('€2.00')).toBeVisible();
  expect(screen.getByText('€0.00')).toBeVisible();
  expect(screen.getByRole('button', { name: /useBalance/ })).toBeEnabled();
});
it('sends lead_created with the server event id after the story is queued', async () => {
  mockFetch(
    { runId: 'run-1', adEventId: 'story_run-1' },
    { priceCents: 500, balanceCents: 500, walletCents: 500, stripeCents: 0, isFree: false },
  );
  await generate();

  expect(mockTrackOpenAiAdsEvent).toHaveBeenCalledTimes(1);
  expect(mockTrackOpenAiAdsEvent).toHaveBeenCalledWith({
    eventType: 'lead_created',
    eventId: 'story_run-1',
    data: { type: 'customer_action' },
  });
});

it('does not send lead_created when the response has no adEventId', async () => {
  mockFetch(
    { runId: 'run-1' },
    { priceCents: 500, balanceCents: 500, walletCents: 500, stripeCents: 0, isFree: false },
  );
  await generate();

  expect(mockTrackOpenAiAdsEvent).not.toHaveBeenCalled();
});

it.each([
  ['story-1', 'signed-in-user', 'Draft Author', 'Draft dedication'],
  ['another-story', 'signed-in-user', 'Saved Author', 'Saved dedication'],
  ['story-1', 'another-user', 'Saved Author', 'Saved dedication'],
])(
  'only uses local book details when the active draft %s and account %s match the review',
  async (draftId, draftOwner, customAuthor, dedicationMessage) => {
    history.replaceState(null, '', '?edit=story-1');
    setCurrentStoryId(draftId);
    setStep1Data(
      { customAuthor: 'Draft Author', dedicationMessage: 'Draft dedication' },
      draftOwner,
    );
    jest.mocked(fetchStoryData).mockResolvedValueOnce({
      storyId: 'story-1',
      title: 'Dragon Days',
      place: null,
      targetAudience: null,
      novelStyle: null,
      graphicalStyle: null,
      plotDescription: null,
      additionalRequests: null,
      imageGenerationInstructions: null,
      customAuthor: 'Saved Author',
      dedicationMessage: 'Saved dedication',
    });
    mockFetch(
      { runId: 'run-1' },
      { priceCents: 500, balanceCents: 500, walletCents: 500, stripeCents: 0, isFree: false },
    );

    await generate();

    const request = jest
      .mocked(global.fetch)
      .mock.calls.find(([url]) => url === '/api/stories/complete');
    expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({
      storyId: 'story-1',
      customAuthor,
      dedicationMessage,
    });
  },
);
