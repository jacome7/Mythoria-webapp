import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { PurchaserPrintOrder, PurchaserPrintOrderSummary } from '@/lib/print/purchaser-orders';
import PurchaserPrintOrders from './PurchaserPrintOrders';

const mockUseAuth = jest.fn();
jest.mock('@clerk/nextjs', () => ({ useAuth: () => mockUseAuth() }));
jest.mock('next-intl', () => ({
  useLocale: () => 'en-US',
  useTranslations: () => (key: string, values?: Record<string, string | number>) =>
    [key, ...Object.values(values ?? {})].join(' '),
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const id = 'c0ffee12-6847-4064-8e17-d3cd36267952';
const secondId = 'aa000002-4886-4974-b14e-f174b0976b32';
const summary: PurchaserPrintOrderSummary = {
  id,
  orderNumber: 'C0FFEE12',
  storyId: 'published-story',
  title: 'The Moon and the Sea',
  requestedAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  product: 'square',
  binding: 'hardcover',
  copies: 3,
  payment: { cents: 3600 },
  deliveryPriority: 'faster',
  fasterDeliveryCredits: 9,
  status: 'proof_ready',
};
const proofPath = `/api/print-orders/${id}/proof/2`;
const order: PurchaserPrintOrder = {
  ...summary,
  delivery: {
    name: 'Gift Recipient',
    street1: 'Rua do Mar 24',
    city: 'Lisboa',
    postcode: '1000-001',
    countryCode: 'PT',
  },
  proof: {
    version: 2,
    sourcePageCount: 33,
    normalizedPageCount: 34,
    addedBlankPages: 1,
    interiorUrl: `${proofPath}/interior`,
    coverUrl: `${proofPath}/cover`,
  },
  reviewDeadline: null,
  reviewStatus: 'staff_review',
  reviewDurationHours: null,
  releasePlan: 'team',
  canApproveProof: false,
  estimatedArrival: null,
  usesLulu: false,
  canRequestCancellation: false,
  refund: {
    creditsReturned: 0,
    walletCentsReturned: 0,
    externalCentsReturned: 0,
    externalStatus: null,
  },
  tracking: [],
};
const originalFetch = global.fetch;
const response = (data: unknown, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => data,
});

beforeEach(() => {
  mockUseAuth.mockReturnValue({ isLoaded: true, userId: 'purchaser' });
  global.fetch = jest.fn();
});

afterEach(() => {
  global.fetch = originalFetch;
});

it('lists different purchases of the same book with their own order references and links', async () => {
  jest.mocked(fetch).mockResolvedValue(
    response({
      orders: [
        summary,
        { ...summary, id: secondId, orderNumber: 'AA000002', product: 'a5', status: 'received' },
      ],
    }) as Response,
  );
  render(<PurchaserPrintOrders />);

  expect(await screen.findAllByRole('heading', { name: summary.title! })).toHaveLength(2);
  expect(screen.getByRole('link', { name: /C0FFEE12/ })).toHaveAttribute(
    'href',
    `/en-US/print-orders/${id}`,
  );
  expect(screen.getByRole('link', { name: /AA000002/ })).toHaveAttribute(
    'href',
    `/en-US/print-orders/${secondId}`,
  );
  expect(fetch).toHaveBeenCalledWith(
    '/api/print-orders',
    expect.objectContaining({ cache: 'no-store' }),
  );
});

it('displays the direct delivery surcharge once in euros', async () => {
  jest.mocked(fetch).mockResolvedValue(
    response({
      order: { ...order, fasterDeliveryCredits: 0, fasterDeliveryCents: 900 },
    }) as Response,
  );
  render(<PurchaserPrintOrders orderId={id} />);
  expect(await screen.findByText('faster (+€9.00)')).toBeInTheDocument();
});

it('shows the frozen gift address, current proof pair and confirmed normalization count', async () => {
  jest
    .mocked(fetch)
    .mockResolvedValue(
      response({ order: { ...order, christmasDeliveryBy: '2026-12-24' } }) as Response,
    );
  render(<PurchaserPrintOrders orderId={id} proofUnavailable />);

  expect(await screen.findByText('Gift Recipient')).toBeInTheDocument();
  expect(screen.getByText('faster (extraCredits 9)')).toBeInTheDocument();
  expect(screen.getByText('Rua do Mar 24')).toBeInTheDocument();
  expect(screen.getByText('Portugal')).toBeInTheDocument();
  expect(screen.getByText('proofVersion 2')).toBeInTheDocument();
  expect(screen.getByText('confirmedDelivery')).toBeInTheDocument();
  expect(screen.getByText('proofBlankPages 1')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('orders.proofLinkUnavailable');
  expect(screen.getByRole('link', { name: 'openInterior' })).toHaveAttribute(
    'href',
    `${proofPath}/interior?locale=en-US`,
  );
  expect(screen.getByRole('link', { name: 'openCover' })).toHaveAttribute(
    'href',
    `${proofPath}/cover?locale=en-US`,
  );
  expect(screen.queryByText(/reviewDeadline|approve/i)).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'tracking' })).not.toBeInTheDocument();
});

it('shows tracking details when available and handles the absence of a purchaser proof', async () => {
  const url = 'https://carrier.example/track/EX12';
  jest.mocked(fetch).mockResolvedValue(
    response({
      order: {
        ...order,
        status: 'shipped',
        proof: null,
        tracking: [{ carrier: 'Example Express', number: 'EX12', url }],
      },
    }) as Response,
  );
  render(<PurchaserPrintOrders orderId={id} />);

  expect(await screen.findByText('status.shipped')).toBeInTheDocument();
  expect(screen.getByText('proofUnavailable')).toBeInTheDocument();
  expect(screen.queryByText(/reviewPending|teamRelease|automaticRelease/)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'openInterior' })).not.toBeInTheDocument();
  const tracking = screen.getByRole('heading', { name: 'tracking' }).closest('section')!;
  expect(
    within(tracking).getByRole('link', { name: 'trackShipment Example Express EX12' }),
  ).toHaveAttribute('href', url);
});

it('drops details from the previous account before showing the generic unavailable page', async () => {
  jest
    .mocked(fetch)
    .mockResolvedValueOnce(response({ order }) as Response)
    .mockResolvedValueOnce(response({}, 404) as Response);
  const view = render(<PurchaserPrintOrders orderId={id} />);
  expect(await screen.findByText('Gift Recipient')).toBeInTheDocument();

  mockUseAuth.mockReturnValue({ isLoaded: true, userId: 'another-account' });
  view.rerender(<PurchaserPrintOrders orderId={id} />);
  expect(screen.queryByText('Gift Recipient')).not.toBeInTheDocument();
  expect(await screen.findByRole('heading', { name: 'unavailableTitle' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'openInterior' })).not.toBeInTheDocument();
});

it('retries a temporary load failure and shows an empty order history', async () => {
  jest
    .mocked(fetch)
    .mockResolvedValueOnce(response({}, 503) as Response)
    .mockResolvedValueOnce(response({ orders: [] }) as Response);
  render(<PurchaserPrintOrders />);

  expect(await screen.findByRole('alert')).toHaveTextContent('loadError');
  fireEvent.click(screen.getByRole('button', { name: 'retry' }));
  expect(await screen.findByText('empty')).toBeInTheDocument();
});

it('confirms a cancellation request and refreshes the purchaser-visible pause', async () => {
  jest
    .mocked(fetch)
    .mockResolvedValueOnce(
      response({ order: { ...order, canRequestCancellation: true } }) as Response,
    )
    .mockResolvedValueOnce(response({ status: 'cancellation_requested' }) as Response)
    .mockResolvedValueOnce(
      response({
        order: { ...order, status: 'cancellation_requested', releasePlan: null },
      }) as Response,
    );
  render(<PurchaserPrintOrders orderId={id} />);

  const action = await screen.findByRole('button', { name: 'support.requestCancellation' });
  expect(screen.getByText('€36.00')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'support.address' })).toHaveAttribute(
    'href',
    'mailto:support@mythoria.pt?subject=support.addressSubject%20C0FFEE12',
  );
  fireEvent.click(action);
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'support.sendRequest' }));
  expect(await screen.findByText('status.cancellation_requested')).toBeInTheDocument();
  expect(screen.getByText('cancellationRequested')).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'support.requestCancellation' }),
  ).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith(
    `/api/print-orders/${id}/request-cancellation`,
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ confirm: true }) }),
  );
});

const reviewReady = {
  ...order,
  reviewStatus: 'awaiting_response',
  reviewDeadline: '2099-12-03T10:00:00.000Z',
  reviewDurationHours: 24,
  canApproveProof: true,
} as const;

it.each([
  ['automatic', 'awaiting_response', 'automaticRelease'],
  ['automatic', 'approved', 'automaticQueued'],
  ['team', 'awaiting_response', 'teamRelease'],
] as const)(
  'shows the %s release path while review is %s',
  async (releasePlan, reviewStatus, copy) => {
    jest
      .mocked(fetch)
      .mockResolvedValue(
        response({ order: { ...reviewReady, releasePlan, reviewStatus } }) as Response,
      );
    render(<PurchaserPrintOrders orderId={id} />);
    expect(await screen.findByText(new RegExp(copy))).toBeInTheDocument();
  },
);

it('offers optional early approval and a correction deadline without asking for confirmation first', async () => {
  jest
    .mocked(fetch)
    .mockResolvedValue(
      response({ order: { ...reviewReady, releasePlan: 'automatic' } }) as Response,
    );
  render(<PurchaserPrintOrders orderId={id} />);

  expect(
    await screen.findByText(/reviewStatus.awaiting_response.*automaticRelease/),
  ).toBeInTheDocument();
  expect(screen.getByText(/reviewDeadline.*2099/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'approve' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'report' })).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  ['awaiting_response', 'onHold'],
  ['objection', 'reviewStatus.objection'],
] as const)(
  'shows a pause without a deadline or automatic promise for %s',
  async (reviewStatus, copy) => {
    jest.mocked(fetch).mockResolvedValue(
      response({
        order: {
          ...reviewReady,
          status: 'on_hold',
          releasePlan: null,
          reviewStatus,
          canApproveProof: false,
        },
      }) as Response,
    );
    render(<PurchaserPrintOrders orderId={id} />);

    expect(await screen.findByText(copy)).toBeInTheDocument();
    expect(
      screen.queryByText(/reviewDeadline|teamRelease|automaticRelease|shippingPending/),
    ).not.toBeInTheDocument();
  },
);

it('opens an email approval link without a write and requires a deliberate confirmation', async () => {
  jest
    .mocked(fetch)
    .mockResolvedValueOnce(response({ order: reviewReady }) as Response)
    .mockResolvedValueOnce(response({ status: 'approved' }) as Response)
    .mockResolvedValueOnce(
      response({
        order: { ...reviewReady, reviewStatus: 'approved', canApproveProof: false },
      }) as Response,
    );
  render(<PurchaserPrintOrders orderId={id} reviewLink={{ action: 'approve', version: 2 }} />);
  const submit = await screen.findByRole('button', { name: 'confirmApproval' });
  expect(submit).toBeDisabled();
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('checkbox', { name: 'confirmText' }));
  fireEvent.click(submit);
  expect(await screen.findByText('approved')).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith(
    `/api/print-orders/${id}/review`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ decision: 'approve', proofVersion: 2, confirm: true }),
    }),
  );
  expect(screen.queryByRole('button', { name: 'approve' })).not.toBeInTheDocument();
});

it('does not make the current proof approvable from an old approval link without a new action', async () => {
  jest.mocked(fetch).mockResolvedValue(response({ order: reviewReady }) as Response);
  render(<PurchaserPrintOrders orderId={id} reviewLink={{ action: 'approve', version: 1 }} />);
  expect(await screen.findByText('staleApproval')).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  [2, 'urgent_review', 'urgentReview'],
  [1, 'stale_version', 'previousReport'],
] as const)(
  'reports against link version %s and describes the %s outcome',
  async (version, status, notice) => {
    const shipped = { ...reviewReady, status: 'shipped', canApproveProof: false };
    jest
      .mocked(fetch)
      .mockResolvedValueOnce(response({ order: shipped }) as Response)
      .mockResolvedValueOnce(response({ status }) as Response)
      .mockResolvedValueOnce(response({ order: shipped }) as Response);
    render(<PurchaserPrintOrders orderId={id} reviewLink={{ action: 'report', version }} />);
    expect(
      await screen.findByRole('heading', { name: `reportTitle ${version}` }),
    ).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'sendReport' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('reason'), {
      target: { value: 'Please check page six' },
    });
    fireEvent.click(submit);
    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      `/api/print-orders/${id}/review`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          decision: 'object',
          proofVersion: version,
          reason: 'Please check page six',
        }),
      }),
    );
  },
);
