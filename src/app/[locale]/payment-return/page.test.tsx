import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import PaymentReturnPage from './page';
import { CheckoutError, saveCheckout } from '@/components/direct-payments/checkout-client';
import { completeCheckout } from '@/components/direct-payments/complete-checkout';

jest.mock('@clerk/nextjs', () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) =>
    when === 'signed-in' ? children : null,
  useAuth: () => ({ userId: 'owner' }),
  RedirectToSignIn: () => null,
}));
jest.mock('next-intl', () => ({
  useLocale: () => 'en-US',
  useTranslations: () => (key: string) => key,
}));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('directOrderId=order-1'),
}));
jest.mock('@/components/StoryGenerationProgress', () => ({
  __esModule: true,
  default: ({ storyId, retryUrl }: { storyId: string; retryUrl: string }) => (
    <a href={retryUrl}>{storyId}</a>
  ),
}));
jest.mock('@/components/direct-payments/complete-checkout', () => ({
  completeCheckout: jest.fn().mockResolvedValue({ storyId: 'story-1' }),
}));

function mockOrder(order: Record<string, unknown> = {}, checkoutUrl?: string) {
  const response = {
    ok: true,
    json: async () => ({
      order: {
        id: 'order-1',
        requestKey: 'attempt-1',
        targetId: 'story-1',
        product: 'audiobook',
        status: 'ready',
        stripeCents: 500,
        ...order,
      },
      checkoutUrl,
    }),
  } as Response;
  global.fetch = jest.fn().mockResolvedValue(response);
  return response;
}

const originalFetch = global.fetch;
beforeEach(() => mockOrder());

afterEach(() => {
  global.fetch = originalFetch;
  sessionStorage.clear();
  jest.clearAllMocks();
});

it('resumes the confirmed action after the owner’s order is verified', async () => {
  saveCheckout({
    input: { product: 'audiobook', targetId: 'story-1' },
    action: {
      kind: 'audiobook',
      storyId: 'story-1',
      body: { voice: 'Zephyr', includeBackgroundMusic: false },
    },
    returnPath: '/en-US/payment-return?request=attempt-1',
    requestKey: 'attempt-1',
    orderId: 'order-1',
  });
  render(<PaymentReturnPage />);

  expect(await screen.findByText('submitted')).toBeVisible();
  expect(completeCheckout).toHaveBeenCalledWith(
    expect.objectContaining({
      action: expect.objectContaining({ body: { voice: 'Zephyr', includeBackgroundMusic: false } }),
    }),
    'order-1',
  );
  expect(screen.getByRole('link', { name: 'continue' })).toHaveAttribute(
    'href',
    '/en-US/stories/listen/story-1',
  );
});

it('links to the verified book and payment history when the original browser tab has closed', async () => {
  render(<PaymentReturnPage />);

  expect(await screen.findByText('ready')).toBeVisible();
  expect(completeCheckout).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'resumePurchase' })).toHaveAttribute(
    'href',
    '/en-US/stories/listen/story-1?recoverOrder=order-1',
  );
  expect(screen.getByRole('link', { name: 'paymentHistory' })).toHaveAttribute(
    'href',
    '/en-US/credits-and-payments',
  );
});

it('resumes pending payment in a fresh tab without creating another order', async () => {
  mockOrder({ product: 'ebook', status: 'pending_payment' }, 'https://checkout.stripe.com/test');
  render(<PaymentReturnPage />);

  expect(await screen.findByRole('link', { name: 'resumeAmount' })).toHaveAttribute(
    'href',
    'https://checkout.stripe.com/test',
  );
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(completeCheckout).not.toHaveBeenCalled();
});

it.each([
  ['audiobook', { voice: 'Zephyr', includeBackgroundMusic: false }],
  ['self_print', { emails: ['reader@example.test'] }],
] as const)('retries the same %s order after dispatch returns 503', async (product, body) => {
  const pending = {
    input: { product, targetId: 'story-1' },
    action: { kind: product, storyId: 'story-1', body },
    returnPath: '/en-US/payment-return',
    requestKey: 'attempt-1',
    orderId: 'order-1',
  };
  mockOrder({ product, status: 'consumed', actionId: 'run-1', dispatchPending: true });
  saveCheckout(pending);
  jest.mocked(completeCheckout).mockRejectedValueOnce(new CheckoutError('dispatch_unavailable'));
  render(<PaymentReturnPage />);

  expect(await screen.findByText('startError')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'retry' }));
  expect(
    await screen.findByText(product === 'self_print' ? 'pdfPurchased' : 'submitted'),
  ).toBeVisible();
  expect(completeCheckout).toHaveBeenNthCalledWith(1, pending, 'order-1');
  expect(completeCheckout).toHaveBeenNthCalledWith(2, pending, 'order-1');
  expect(jest.mocked(global.fetch).mock.calls.map(([url]) => url)).toEqual([
    '/api/direct-payments/orders/order-1',
    '/api/direct-payments/orders/order-1',
  ]);
});

it.each([
  ['audiobook', '/en-US/stories/listen/story-1?recoverOrder=order-1'],
  ['self_print', '/en-US/self-print/story-1?recoverOrder=order-1'],
])(
  'reopens the original %s form if the dispatch inputs were lost with the tab',
  async (product, href) => {
    mockOrder({ product, status: 'consumed', actionId: 'run-1', dispatchPending: true });
    render(<PaymentReturnPage />);

    expect(await screen.findByText('dispatchReady')).toBeVisible();
    expect(screen.getByRole('link', { name: 'retryPurchase' })).toHaveAttribute('href', href);
    expect(completeCheckout).not.toHaveBeenCalled();
  },
);

it('retries the verified eBook story and order when the original draft tab is gone', async () => {
  mockOrder({ product: 'ebook', restoredAt: '2026-12-14T00:00:00Z' });
  render(<PaymentReturnPage />);

  expect(await screen.findByRole('link', { name: 'retryPurchase' })).toHaveAttribute(
    'href',
    '/en-US/tell-your-story/step-5?edit=story-1&recoverOrder=order-1',
  );
  expect(completeCheckout).not.toHaveBeenCalled();
});

it('retries the saved paid print from a fresh tab and links to the order only after ticket confirmation', async () => {
  const status = mockOrder({
    product: 'print',
    status: 'consumed',
    actionId: 'original-print',
    printTicketPending: true,
    printOrderAvailable: false,
  });
  jest
    .mocked(global.fetch)
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({
      ok: false,
      json: async () => ({ code: 'print_ticket_pending' }),
    } as Response)
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ request: { id: 'original-print', copies: 1 } }),
    } as Response);
  render(<PaymentReturnPage />);

  expect(await screen.findByText('printTicketPending')).toBeVisible();
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('link', { name: 'continue' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'retry' }));
  expect(await screen.findByText('printTicketRetryFailed')).toBeVisible();
  expect(screen.queryByRole('link', { name: 'continue' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'retry' }));
  expect(await screen.findByRole('link', { name: 'continue' })).toHaveAttribute(
    'href',
    '/en-US/print-orders/original-print',
  );
  for (const [url, request] of jest.mocked(global.fetch).mock.calls.slice(1)) {
    expect(url).toBe('/api/print-requests/checkout');
    expect(request?.method).toBe('POST');
    expect(JSON.parse(String(request?.body))).toEqual({ recover: { directOrderId: 'order-1' } });
  }
  expect(completeCheckout).not.toHaveBeenCalled();
});

it('shows payment confirmation when the original checkout reserves the print but ticket creation fails', async () => {
  const options = { format: 'softcover', copies: 1, delivery: 'mail' } as const;
  mockOrder({ product: 'print', options });
  saveCheckout({
    input: { product: 'print', targetId: 'story-1', options },
    action: { kind: 'print', storyId: 'story-1', body: {} },
    returnPath: '/en-US/payment-return',
    requestKey: 'attempt-1',
    orderId: 'order-1',
  });
  jest.mocked(completeCheckout).mockRejectedValueOnce(new CheckoutError('print_ticket_pending'));
  render(<PaymentReturnPage />);

  expect(await screen.findByText('printTicketPending')).toBeVisible();
  expect(screen.getByRole('button', { name: 'retry' })).toBeVisible();
  expect(screen.queryByRole('link', { name: 'continue' })).not.toBeInTheDocument();
});

it('shows live progress for an already submitted eBook without resubmitting', async () => {
  mockOrder({ product: 'premium_ebook', status: 'consumed' });
  render(<PaymentReturnPage />);

  expect(await screen.findByRole('link', { name: 'story-1' })).toHaveAttribute(
    'href',
    '/en-US/tell-your-story/step-5?edit=story-1&recoverOrder=order-1',
  );
  expect(completeCheckout).not.toHaveBeenCalled();
});

it.each([
  ['print', '/en-US/print-orders/fulfillment-1', 'continue'],
  ['self_print', '/en-US/self-print/story-1?run=fulfillment-1', 'viewPdf'],
])('opens the submitted %s purchase from the verified order', async (product, href, label) => {
  mockOrder({ product, status: 'consumed', actionId: 'fulfillment-1' });
  render(<PaymentReturnPage />);

  expect(await screen.findByRole('link', { name: label })).toHaveAttribute('href', href);
  expect(completeCheckout).not.toHaveBeenCalled();
});
