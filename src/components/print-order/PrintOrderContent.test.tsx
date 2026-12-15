import { TextEncoder } from 'node:util';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React, { Suspense, type ComponentType, type ReactNode } from 'react';
import PrintOrderContent from './PrintOrderContent';

const mockTrackOpenAiAdsEvent = jest.fn();
jest.mock('@/lib/openai-ads/pixel', () => ({
  trackOpenAiAdsEvent: (...args: unknown[]) => mockTrackOpenAiAdsEvent(...args),
}));
jest.mock('next-intl', () => ({
  useLocale: () => 'en-US',
  useTranslations: () => (key: string) => key,
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
jest.mock('@/lib/analytics', () => ({
  getGoogleAnalyticsContext: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: (loader: () => Promise<{ default: ComponentType<Record<string, unknown>> }>) => {
    const Lazy = React.lazy(loader);
    const Dynamic = (props: Record<string, unknown>) => (
      <Suspense fallback={null}>
        <Lazy {...props} />
      </Suspense>
    );
    return Dynamic;
  },
}));
jest.mock('@/components/print-order/steps/StoryStep', () => ({
  __esModule: true,
  default: ({ onNext }: { onNext: () => void }) => (
    <button type="button" onClick={onNext}>
      story-next
    </button>
  ),
}));
jest.mock('@/components/print-order/steps/AddressStep', () => ({
  __esModule: true,
  default: ({
    onNext,
    onEditAddress,
    onSaveAddress,
    selectedAddress,
    editingAddress,
  }: {
    onNext: () => void;
    onEditAddress: (address: unknown) => void;
    onSaveAddress: (address: unknown) => void;
    selectedAddress: { line1: string };
    editingAddress: { line1: string } | null;
  }) => (
    <>
      <button type="button" onClick={onNext}>
        address-next
      </button>
      <button type="button" onClick={() => onEditAddress(selectedAddress)}>
        edit-address
      </button>
      {editingAddress && (
        <button
          type="button"
          onClick={() => onSaveAddress({ ...editingAddress, line1: 'Rua nova' })}
        >
          save-address
        </button>
      )}
    </>
  ),
}));
jest.mock('@/components/print-order/steps/PaymentStep', () => ({
  __esModule: true,
  default: ({
    address,
    story,
    onEditionChanged,
  }: {
    address: { line1: string };
    story: { editionRevision?: string };
    onEditionChanged: () => void;
  }) => (
    <>
      <output>{address.line1}</output>
      <output>{story.editionRevision}</output>
      <button type="button" onClick={onEditionChanged}>
        edition-changed
      </button>
    </>
  ),
}));

const originalFetch = global.fetch;

function mockFetch(
  printBody: Record<string, unknown>,
  onSubmit?: (init?: RequestInit) => Response | void,
  getStory?: () => Record<string, unknown>,
) {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/print-requests/story/story-1') {
      return {
        ok: true,
        json: async () => ({
          story: {
            storyId: 'story-1',
            status: 'published',
            title: 'Story',
            chapterCount: 3,
            ...getStory?.(),
          },
        }),
      };
    }
    if (url === '/api/addresses') {
      return {
        ok: true,
        json: async () => ({
          success: true,
          addresses: [{ addressId: 'addr-1', type: 'delivery', line1: 'Rua', city: 'Lisboa' }],
        }),
      };
    }
    if (url === '/api/addresses/addr-1' && init?.method === 'PUT') {
      return {
        ok: true,
        json: async () => ({ success: true, address: JSON.parse(String(init.body)) }),
      };
    }
    if (url === '/api/print-requests/checkout') {
      return onSubmit?.(init) ?? { ok: true, status: 200, json: async () => printBody };
    }
    throw new Error(`Unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
}

const storedIntentId = 'c0ffee12-6847-4064-8e17-d3cd36267951';
const storageKey = 'mythoria:print-intent:story:story-1';

async function checkSavedOrder() {
  sessionStorage.setItem(storageKey, storedIntentId);
  const view = render(<PrintOrderContent storyId="story-1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'buttons.checkOrder' }));
  return view;
}

async function placeOrder() {
  await checkSavedOrder();
  await screen.findByRole('heading', { name: 'confirmation.title' });
}

beforeEach(() => {
  sessionStorage.clear();
  mockTrackOpenAiAdsEvent.mockReset();
});
afterEach(() => {
  global.fetch = originalFetch;
});

it('sends print_order_requested with the server event id and copies', async () => {
  mockFetch({ success: true, request: { id: 'print-1', copies: 2 }, adEventId: 'print_print-1' });
  await placeOrder();

  expect(mockTrackOpenAiAdsEvent).toHaveBeenCalledTimes(1);
  expect(mockTrackOpenAiAdsEvent).toHaveBeenCalledWith({
    eventType: 'custom',
    customEventName: 'print_order_requested',
    eventId: 'print_print-1',
    data: {
      type: 'custom',
      contents: [{ id: 'print_order', name: 'Printed book', content_type: 'service', quantity: 2 }],
    },
  });
});

it('does not send print_order_requested without a server event id', async () => {
  mockFetch({ success: true, request: { id: 'print-1' } });
  await placeOrder();

  expect(mockTrackOpenAiAdsEvent).not.toHaveBeenCalled();
});

const printRequestId = 'c0ffee12-6847-4064-8e17-d3cd36267952';

it('shows the received order reference and links to the purchased print order', async () => {
  mockFetch({
    success: true,
    request: {
      id: printRequestId,
      timing: { usesLulu: true, reviewHours: 24, automaticLuluRelease: true },
    },
  });
  await placeOrder();

  expect(screen.getByText('C0FFEE12')).toBeInTheDocument();
  expect(screen.getByText('confirmation.message')).toBeInTheDocument();
  expect(screen.getByText(/reviewPending.*automaticRelease/)).toBeInTheDocument();
  expect(screen.getByText('productionLulu')).toBeInTheDocument();
  expect(screen.getByText('shippingPending')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'orders.viewOrder' })).toHaveAttribute(
    'href',
    `/en-US/print-orders/${printRequestId}`,
  );
});

it('shows a confirmed Christmas deadline only when it was saved on the receipt', async () => {
  mockFetch({
    success: true,
    request: { id: printRequestId, timing: { usesLulu: true, christmasDeliveryBy: '2026-12-24' } },
  });
  await placeOrder();
  expect(screen.getByText('confirmedDelivery')).toBeInTheDocument();
  expect(screen.queryByText('shippingPending')).toBeNull();
});

it('uses the recorded euro delivery surcharge when the recovered receipt has one', async () => {
  mockFetch({
    success: true,
    request: {
      id: printRequestId,
      deliveryPriority: 'faster',
      fasterDeliveryCents: 900,
      fasterDeliveryCredits: 9,
    },
  });
  await placeOrder();
  expect(screen.getByText('+€9.00')).toBeInTheDocument();
  expect(screen.queryByText('delivery.extraCredits')).toBeNull();
});

it('reuses a saved historical intent after response loss and reload and preserves the original credit surcharge', async () => {
  const bodies: unknown[] = [];
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    mockFetch(
      {
        success: true,
        request: { id: printRequestId, deliveryPriority: 'faster', fasterDeliveryCredits: 9 },
      },
      (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        if (bodies.length === 1) throw new TypeError('Interrupted after lookup');
      },
    );
    const first = await checkSavedOrder();
    await screen.findByText('errors.orderPending');
    first.unmount();
    render(<PrintOrderContent storyId="story-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'buttons.checkOrder' }));
    await screen.findByRole('heading', { name: 'confirmation.title' });
    expect(screen.getByText('C0FFEE12')).toBeInTheDocument();
    expect(screen.getByText('delivery.extraCredits')).toBeInTheDocument();
    expect(bodies).toEqual(
      Array(2).fill({
        recover: expect.objectContaining({ storyId: 'story-1', intentId: storedIntentId }),
      }),
    );
    expect(sessionStorage.getItem(storageKey)).toBeNull();
  } finally {
    errorLog.mockRestore();
  }
});

it('retries an uncertain historical recovery using the same intent', async () => {
  const bodies: string[] = [];
  mockFetch({ success: true }, (init) => {
    bodies.push(String(init?.body));
    if (bodies.length === 1)
      return { status: 503, json: async () => ({ code: 'print_ticket_pending' }) } as Response;
  });
  await checkSavedOrder();
  expect(await screen.findByText('errors.orderPending')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'buttons.checkOrder' }));
  await screen.findByRole('heading', { name: 'confirmation.title' });
  expect(bodies).toHaveLength(2);
  expect(JSON.parse(bodies[0])).toMatchObject({ recover: { intentId: storedIntentId } });
  expect(bodies[1]).toBe(bodies[0]);
});

it('removes a missing historical intent so the customer can start direct checkout', async () => {
  mockFetch(
    {},
    () => ({ status: 404, json: async () => ({ code: 'print_intent_not_found' }) }) as Response,
  );
  await checkSavedOrder();
  await screen.findByRole('button', { name: 'story-next' });
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  expect(screen.queryByRole('link', { name: 'payment.getMoreCredits' })).toBeNull();
});

it('reloads a revised edition and asks the purchaser to review it again', async () => {
  const getStory = jest
    .fn()
    .mockReturnValueOnce({ editionRevision: 'revision-1' })
    .mockReturnValue({ editionRevision: 'revision-2' });
  mockFetch({}, undefined, getStory);
  render(<PrintOrderContent storyId="story-1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'story-next' }));
  fireEvent.click(await screen.findByRole('button', { name: 'address-next' }));
  expect(await screen.findByText('revision-1')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'edition-changed' }));
  expect(await screen.findByText('errors.editionChanged')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'story-next' }));
  fireEvent.click(screen.getByRole('button', { name: 'address-next' }));
  expect(await screen.findByText('revision-2')).toBeInTheDocument();
  expect(global.fetch).not.toHaveBeenCalledWith('/api/print-requests/checkout', expect.anything());
});

it('uses the updated shipping data after editing the selected address', async () => {
  mockFetch({ success: true });
  render(<PrintOrderContent storyId="story-1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'story-next' }));
  fireEvent.click(await screen.findByRole('button', { name: 'edit-address' }));
  fireEvent.click(screen.getByRole('button', { name: 'save-address' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'save-address' })).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'address-next' }));
  expect(await screen.findByText('Rua nova')).toBeInTheDocument();
});
