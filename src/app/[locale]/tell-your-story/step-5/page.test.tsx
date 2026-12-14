import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { isValidElement, type ReactNode } from 'react';
import Step5Page from './page';
import { DirectPaymentsProvider } from '@/components/direct-payments/DirectPaymentsProvider';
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
jest.mock('@/lib/consent', () => ({ ensureConsentChoice: jest.fn().mockResolvedValue(undefined) }));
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

function mockFetch(
  completeBody: Record<string, unknown> = {},
  {
    balance = 10,
    cost = 5,
    biographerCost,
    status = 202,
  }: {
    balance?: number | null;
    cost?: number | null;
    biographerCost?: number;
    status?: number;
  } = {},
) {
  global.fetch = jest.fn(async (url: string) => {
    if (url === '/api/my-credits') {
      return { ok: balance !== null, json: async () => ({ currentBalance: balance }) };
    }
    if (url === '/api/pricing/services?storyId=story-1') {
      return {
        ok: true,
        json: async () => ({
          productProfile: biographerCost === undefined ? 'standard' : 'biographer',
          services: [
            ...(cost === null ? [] : [{ cost, serviceCode: 'eBookGeneration' }]),
            ...(biographerCost === undefined
              ? []
              : [{ cost: biographerCost, serviceCode: 'biographerBookGeneration' }]),
          ],
        }),
      };
    }
    if (url === '/api/stories/complete')
      return { ok: status < 400, status, json: async () => completeBody };
    throw new Error(`Unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
}

async function generate() {
  render(<Step5Page />);
  const button = await screen.findByRole('button', { name: 'generate' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(await screen.findByText('generation-progress')).toHaveAttribute(
    'aria-label',
    'Dragon Days',
  );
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
  render(
    <DirectPaymentsProvider enabled>
      <Step5Page />
    </DirectPaymentsProvider>,
  );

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

it('shows the draft title, creation stages, outcomes, and live credit amounts', async () => {
  mockFetch({}, { balance: 23, cost: 7 });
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
  expect(screen.getByText('confirmation.digitalBook: 7')).toBeVisible();
  expect(screen.getByText('confirmation.balanceCredits: 23')).toBeVisible();
  expect(screen.getByRole('button', { name: 'generate' })).toBeEnabled();
});

it('shows the direct first-book price without loading the legacy credit balance', async () => {
  global.fetch = jest.fn(async (url: string) => {
    if (url !== '/api/direct-payments/quote') throw new Error(`Unexpected fetch ${url}`);
    return {
      ok: true,
      json: async () => ({ priceCents: 0, walletCents: 0, stripeCents: 0, isFree: true }),
    };
  }) as unknown as typeof fetch;
  render(
    <DirectPaymentsProvider enabled>
      <Step5Page />
    </DirectPaymentsProvider>,
  );

  expect(await screen.findByText('firstBook')).toBeVisible();
  expect(screen.getByText('€0.00')).toBeVisible();
  expect(screen.getByRole('button', { name: 'createFree' })).toBeEnabled();
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

it('uses the story-specific Biographer price when both digital book services are available', async () => {
  mockFetch({}, { balance: 23, cost: 7, biographerCost: 30 });
  render(<Step5Page />);

  expect(await screen.findByText('confirmation.digitalBook: 30')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('needMoreCredits: 7');
  expect(screen.getByRole('button', { name: 'generate' })).toBeDisabled();
});

it('shows the exact shortfall and purchase link for a confirmed low balance', async () => {
  mockFetch({}, { balance: 0, cost: 5 });
  render(<Step5Page />);

  expect(await screen.findByRole('status')).toHaveTextContent('needMoreCredits: 5');
  expect(screen.getByRole('link', { name: 'getMoreCredits' })).toHaveAttribute(
    'href',
    '/en-US/pricing#buy-credits',
  );
  expect(screen.getByRole('button', { name: 'generate' })).toBeDisabled();
});

it.each([
  [{ balance: null }, 'alerts.failedToFetchUserCredits'],
  [{ cost: null }, 'alerts.failedToFetchPricingData'],
] as const)('blocks generation when credit information is unavailable', async (options, error) => {
  mockFetch({}, options);
  render(<Step5Page />);

  expect(await screen.findByRole('alert')).toHaveTextContent(error);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'generate' })).toBeDisabled();
});
it('sends lead_created with the server event id after the story is queued', async () => {
  mockFetch({ runId: 'run-1', remainingCredits: 5, adEventId: 'story_run-1' });
  await generate();

  expect(mockTrackOpenAiAdsEvent).toHaveBeenCalledTimes(1);
  expect(mockTrackOpenAiAdsEvent).toHaveBeenCalledWith({
    eventType: 'lead_created',
    eventId: 'story_run-1',
    data: { type: 'customer_action' },
  });
});

it('does not send lead_created when the response has no adEventId', async () => {
  mockFetch({ runId: 'run-1', remainingCredits: 5 });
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
    mockFetch({ runId: 'run-1', remainingCredits: 5 });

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

it('shows localized field messages and keeps the draft review available after validation', async () => {
  mockFetch(
    {
      error: 'Invalid request data',
      details: [
        { field: 'customAuthor', code: 'too_long', input: 'private text' },
        { field: 'dedicationMessage', code: 'invalid' },
        { field: 'unexpected field', code: 'invalid' },
      ],
    },
    { status: 400 },
  );
  render(<Step5Page />);
  const button = await screen.findByRole('button', { name: 'generate' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('alerts.authorNameTooLong');
  expect(alert).toHaveTextContent('alerts.dedicationInvalid');
  expect(alert).not.toHaveTextContent('private text');
  expect(alert).not.toHaveTextContent('unexpected field');
  expect(screen.getByRole('link', { name: 'alerts.editStoryDetails' })).toHaveAttribute(
    'href',
    '/en-US/tell-your-story/step-1?returnTo=review',
  );
  expect(screen.queryByText('generation-progress')).not.toBeInTheDocument();
  expect(mockTrackOpenAiAdsEvent).not.toHaveBeenCalled();
});
