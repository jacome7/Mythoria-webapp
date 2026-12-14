import { render, screen, within } from '@testing-library/react';
import { PgDialect } from 'drizzle-orm/pg-core';
import { productGenerationRequests } from '@/db/schema';
import pt from '@/messages/pt-PT/DirectPayments.json';
import recovery from '@/messages/pt-PT/Recovery.json';
import EuroHistory from './EuroHistory';

const mockOrders = jest.fn();
const mockSelect = jest.fn();
const mockJoin = jest.fn();

jest.mock('@/db', () => ({
  db: {
    select: (fields: Record<string, unknown>) => {
      mockSelect(fields);
      const query = {
        from: () => query,
        leftJoin: (...args: unknown[]) => {
          mockJoin(...args);
          return query;
        },
        where: () => query,
        orderBy: () => query,
        limit: async () => (fields.order ? mockOrders() : []),
      };
      return query;
    },
  },
}));
jest.mock('@/db/services', () => ({
  paymentService: { getUserPaymentHistory: async () => [] },
}));
jest.mock('./DirectRefundChoice', () => ({ __esModule: true, default: () => null }));
jest.mock('@/lib/direct-payments/entitlements', () => ({
  ...jest.requireActual('@/lib/direct-payments/entitlements'),
  getDirectBalance: async () => ({
    balanceCents: 0,
    freeEbooks: 0,
    freeImageEdits: 0,
    purchasedImageEdits: 0,
    freeTextEdits: 0,
    purchasedTextEdits: 0,
  }),
}));
jest.mock('next-intl/server', () => ({
  getTranslations: async ({ namespace }: { namespace: string }) => {
    const messages: Record<string, unknown> =
      namespace === 'Recovery' ? recovery : namespace === 'DirectPayments' ? pt.DirectPayments : {};
    return (key: string) => messages[key] ?? key;
  },
}));

const t = pt.DirectPayments;
const settledAt = new Date('2026-12-14T12:00:00Z');

function purchase(product: string, generationStatus: string | null = null) {
  return {
    order: {
      id: `${product}-1`,
      authorId: 'owner-1',
      requestKey: `${product}-request`,
      targetId: 'story-1',
      actionId: `${product}-action`,
      status: 'consumed',
      priceCents: 400,
      stripeCents: 0,
      walletCents: 400,
      refundedCents: 0,
      balanceConvertedCents: 0,
      capturedAt: settledAt,
      createdAt: settledAt,
      product,
    },
    title: 'O meu livro',
    generationStatus,
    printStatus: product === 'print' ? 'awaiting_ticket' : null,
    printTicketId: null,
    walletReleaseCents: null as number | null,
    refundPending: false,
  };
}

async function showHistory(...orders: ReturnType<typeof purchase>[]) {
  mockOrders.mockReturnValue(orders);
  render(await EuroHistory({ locale: 'pt-PT', authorId: 'owner-1' }));
}

beforeEach(() => jest.clearAllMocks());

it('shows payment and resumes wallet-funded audio, PDF and print while fulfillment is awaiting confirmation', async () => {
  const audio = purchase('audiobook', 'pending');
  const pdf = purchase('self_print', 'pending');
  const print = purchase('print');
  await showHistory(audio, pdf, print);

  expect(screen.getAllByText(/· Pago$/)).toHaveLength(3);
  expect(screen.getAllByText(recovery.dispatchReady)).toHaveLength(2);
  expect(screen.getByText(t.printTicketPending)).toBeVisible();
  const resumes = screen.getAllByRole('link', { name: t.resumeOrder });
  for (const [index, { order }] of [audio, pdf, print].entries()) {
    expect(resumes[index]).toHaveAttribute(
      'href',
      `/pt-PT/payment-return?directOrderId=${order.id}&request=${order.requestKey}`,
    );
  }
  expect(screen.queryByText(/Concluído/)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: t.viewPurchase })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: t.viewFiles })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: t.viewOrder })).not.toBeInTheDocument();

  expect(mockSelect).toHaveBeenCalledTimes(2);
  const join = mockJoin.mock.calls.find(([table]) => table === productGenerationRequests)?.[1];
  const query = new PgDialect().sqlToQuery(join);
  expect(query.sql).toContain(
    '"product_generation_requests"."run_id" = "direct_orders"."action_id"',
  );
  expect(query.sql).toContain(
    '"product_generation_requests"."author_id" = "direct_orders"."author_id"',
  );
  expect(query.sql).toContain(
    '"product_generation_requests"."story_id" = "direct_orders"."target_id"',
  );
  expect(query.params).toEqual([
    'direct_payment',
    'audiobook',
    'audiobook_generation',
    'self_print',
    'self_print',
  ]);
});

it('shows a queued PDF as processing and reserves the file action for a completed run', async () => {
  const active = purchase('self_print', 'queued');
  const completed = purchase('self_print', 'completed');
  completed.order.id = 'completed-1';
  await showHistory(active, completed);

  const [activeCard, completedCard] = screen.getAllByRole('article');
  expect(within(activeCard).getByText(/· Pago$/)).toBeVisible();
  expect(within(activeCard).getByText(t.processing)).toBeVisible();
  expect(within(activeCard).getByRole('link', { name: t.viewPurchase })).toBeVisible();
  expect(within(activeCard).queryByRole('link', { name: t.viewFiles })).not.toBeInTheDocument();
  expect(within(completedCard).getByRole('link', { name: t.viewFiles })).toBeVisible();
});

it('reports the wallet refund only when the release entry exists', async () => {
  const returned = purchase('text_edits');
  Object.assign(returned.order, {
    status: 'refunded',
    stripeCents: 150,
    walletCents: 100,
    refundedCents: 150,
  });
  returned.walletReleaseCents = 100;
  const kept = purchase('text_edits');
  Object.assign(kept.order, {
    id: 'used-pack',
    status: 'refunded',
    stripeCents: 150,
    walletCents: 100,
    refundedCents: 150,
  });
  await showHistory(returned, kept);

  const [returnedCard, keptCard] = screen.getAllByRole('article');
  const amount = new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' }).format(1);
  expect(within(returnedCard).getByText(t.credited).nextElementSibling?.textContent).toBe(amount);
  expect(within(keptCard).queryByText(t.credited)).not.toBeInTheDocument();
});

it('shows a pending refund in place of the resume action', async () => {
  const pending = purchase('audiobook', 'pending');
  pending.refundPending = true;
  await showHistory(pending);

  expect(screen.getByText(/· Reembolso pendente$/)).toBeVisible();
  expect(screen.queryByText(recovery.dispatchReady)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: t.resumeOrder })).not.toBeInTheDocument();
});
