/** @jest-environment node */

import { PgDialect } from 'drizzle-orm/pg-core';
import { creditLedger, printRequests } from '@/db/schema';
import { LULU_SKUS } from '@/lib/lulu/products';
import { PREMIUM_SQUARE_PACKAGE } from '@/lib/print/premium-edition';
import { proofReviewIdentity } from '@/lib/print/proof-review';
import { GET as list } from './route';
import { GET as availability } from './availability/route';
import { GET as detail } from './[id]/route';
import { GET as download } from './[id]/proof/[version]/[kind]/route';

const mockAuth = jest.fn();
const mockAuthor = jest.fn();
const mockSelect = jest.fn();
const mockJoin = jest.fn();
const mockWhere = jest.fn();
const mockRows = jest.fn();
const mockSign = jest.fn();

jest.mock('@clerk/nextjs/server', () => ({
  auth: () => mockAuth(),
}));
jest.mock('@/db/services', () => ({
  authorService: { getAuthorByClerkId: (userId: string) => mockAuthor(userId) },
}));
jest.mock('@/db', () => {
  const query = {
    from: () => query,
    leftJoin: (...args: unknown[]) => {
      mockJoin(...args);
      return query;
    },
    innerJoin: (...args: unknown[]) => {
      mockJoin(...args);
      return query;
    },
    where: (condition: unknown) => {
      mockWhere(condition);
      return query;
    },
    limit: () => mockRows(),
    orderBy: () => mockRows(),
  };
  return {
    db: {
      select: (fields: object) => {
        mockSelect(fields);
        return query;
      },
    },
  };
});
jest.mock('@/lib/print/proof', () => ({
  ...jest.requireActual('@/lib/print/proof'),
  signedProofLink: (...args: unknown[]) => mockSign(...args),
}));
jest.mock('@/lib/premium-children-book/storage', () => ({}));

const id = '32c3cb83-00c2-4933-972b-916ec8065f18';
const purchaserId = 'c40d6e79-cc4a-4165-99d7-ae09ce1650d0';
const storyId = 'ad38ad04-1cdb-4112-9b85-cfbea25052a1';
const runId = '9e294bca-18b5-485c-a618-fa343819167e';
const revision = 'e507e6d3-41bd-48d0-aaf0-2bda75423bfd';
const requestedAt = new Date('2026-11-25T10:00:00Z');
const proofSentAt = new Date('2026-11-26T11:00:00Z');
const bucket = 'test-print-proof-bucket';
const actualEnv = process.env.PRINT_PROOF_BUCKET;
const signedUrl = 'https://storage.example/file.pdf?generation=230&signature=test';
const request = new Request('https://mythoria.test/api/print-orders');
const dialect = new PgDialect();

function asset(kind: 'interior' | 'cover', provider = 'manual', binding = 'paperback') {
  const sha256 = (kind === 'interior' ? 'a' : 'b').repeat(64);
  return {
    bucket,
    object: `print-orders/${id}/${runId}/${provider}/${binding}/${storyId}/${sha256}/${kind}.pdf`,
    generation: '230',
    sha256,
    size: 12_345,
  };
}

const manualProof = {
  interior: asset('interior'),
  cover: asset('cover'),
  pageCount: 34,
  qaPassed: true,
  qaCriticalCount: 0,
};

function order(overrides: object = {}) {
  return {
    id,
    storyId,
    requestStatus: 'requested',
    requestUpdatedAt: requestedAt,
    requestedAt,
    isSquare: false,
    fulfillmentStatus: 'proof_ready',
    fulfillmentUpdatedAt: proofSentAt,
    binding: 'paperback',
    copies: 1,
    creditsSpent: 27,
    title: 'The purchased book',
    printingOptions: { serviceCode: 'printedSoftCover' },
    proofVersion: 3,
    proof: manualProof,
    runId,
    provider: 'manual',
    proofSentAt,
    quote: null,
    shippingSnapshot: {
      name: 'Gift Recipient',
      street1: 'Example Street 4',
      city: 'Lisbon',
      postcode: '1000-001',
      country_code: 'PT',
      recipient_tax_id: '999999999',
      phone_number: '000000000',
      email: 'recipient@example.test',
      correctedBy: 'internal-account',
    },
    vendor: null,
    luluExternalId: null,
    ...overrides,
  };
}

function openOrder(orderId = id) {
  return detail(request, { params: Promise.resolve({ id: orderId }) });
}

function openProof(version = '3', kind = 'interior') {
  return download(request, { params: Promise.resolve({ id, version, kind }) });
}

beforeEach(() => {
  jest.resetAllMocks();
  process.env.PRINT_PROOF_BUCKET = bucket;
  mockAuth.mockResolvedValue({ userId: 'clerk_purchaser' });
  mockAuthor.mockResolvedValue({ authorId: purchaserId });
  mockSign.mockResolvedValue(signedUrl);
  mockRows.mockResolvedValue([order()]);
});

afterAll(() => {
  if (actualEnv === undefined) delete process.env.PRINT_PROOF_BUCKET;
  else process.env.PRINT_PROOF_BUCKET = actualEnv;
});

it('uses the purchaser account and actual captured credit debit for list and detail', async () => {
  const response = await list();
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  await expect(response.json()).resolves.toEqual({
    orders: [
      {
        id,
        storyId,
        orderNumber: '32C3CB83',
        title: 'The purchased book',
        requestedAt: requestedAt.toISOString(),
        updatedAt: proofSentAt.toISOString(),
        product: 'a5',
        binding: 'paperback',
        copies: 1,
        payment: { credits: 27 },
        deliveryPriority: 'normal',
        fasterDeliveryCredits: 0,
        status: 'proof_ready',
      },
    ],
  });
  expect(mockAuthor).toHaveBeenCalledWith('clerk_purchaser');
  expect(mockSelect.mock.calls[0][0]).not.toHaveProperty('shippingSnapshot');
  expect(mockJoin.mock.calls[0][0]).toBe(printRequests);
  expect(mockJoin.mock.calls[1][0]).toBe(creditLedger);
  const payment = dialect.sqlToQuery(mockJoin.mock.calls[1][1]);
  expect(payment.sql).toContain(
    `"credit_ledger"."idempotency_key" = 'print_order:' || "print_requests"."id"::text`,
  );
  expect(payment.sql).toContain('"credit_ledger"."author_id" = "print_fulfillments"."author_id"');
  expect(payment.sql).toContain('"credit_ledger"."amount" = -"print_fulfillments"."credits_spent"');
  expect(payment.params).toEqual(['printOrder']);

  await openOrder();
  const availabilityResponse = await availability();
  expect(availabilityResponse.headers.get('Cache-Control')).toBe('private, no-store');
  await expect(availabilityResponse.json()).resolves.toEqual({ hasPrintOrders: true });
  expect(mockSelect.mock.calls[2][0]).toEqual({ id: printRequests.id });
  expect(dialect.sqlToQuery(mockWhere.mock.calls[2][0])).toEqual(
    dialect.sqlToQuery(mockWhere.mock.calls[0][0]),
  );

  for (const [condition] of mockWhere.mock.calls) {
    const filter = dialect.sqlToQuery(condition);
    expect(filter.params.slice(0, 4)).toEqual([purchaserId, purchaserId, 0, 'awaiting_ticket']);
    expect(filter.sql).toContain('"print_fulfillments"."author_id" = $1');
    expect(filter.sql).toContain('"print_requests"."author_id" = $2');
    expect(filter.sql).toContain('"print_fulfillments"."credits_spent" > $3');
    expect(filter.sql).toContain('"print_fulfillments"."ticket_id" is not null');
    expect(filter.sql).toContain("'adminPrintOrder'");
    expect(filter.sql).toContain('"direct_orders"."status" in (\'consumed\',\'refunded\')');
    expect(filter.sql).toContain("'staffProofRevision'");
    expect(filter.sql).toContain("not in ('staff_proof', 'admin_order')");
  }
  expect(dialect.sqlToQuery(mockWhere.mock.calls[1][0]).params.at(-1)).toBe(id);
});

it('keeps cancelled direct print orders visible with the exact refund breakdown', async () => {
  const at = proofSentAt.toISOString();
  mockRows.mockResolvedValue([
    order({
      requestStatus: 'cancelled',
      fulfillmentStatus: 'cancelled',
      paidCents: 3200,
      creditsSpent: 0,
      externalRefund: { paid: 2200, refunded: 700, pending: true },
      printingOptions: {
        cancellationRequestedAt: at,
        cancellation: {
          at,
          actor: 'private-operator',
          reason: 'internal reason',
          creditsReturned: 0,
          walletCentsReturned: 1000,
          notifyPurchaser: true,
        },
      },
    }),
  ]);
  const response = await openOrder();
  const body = await response.json();
  expect(body.order).toMatchObject({
    payment: { cents: 3200 },
    status: 'cancelled',
    proof: null,
    canRequestCancellation: false,
    refund: {
      creditsReturned: 0,
      walletCentsReturned: 1000,
      externalCentsReturned: 700,
      externalStatus: 'pending',
    },
  });
  expect(JSON.stringify(body)).not.toContain('private-operator');
  expect(JSON.stringify(body)).not.toContain('internal reason');
});

it('returns false for a purchaser with no print orders', async () => {
  mockRows.mockResolvedValue([]);
  await expect((await availability()).json()).resolves.toEqual({ hasPrintOrders: false });
});

it('does not check for print orders without a signed-in purchaser', async () => {
  mockAuth.mockResolvedValue({ userId: null });
  const response = await availability();
  expect(response.status).toBe(401);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(mockSelect).not.toHaveBeenCalled();
});

it('uses the frozen delivery, minimizes identifying details and includes available tracking', async () => {
  mockRows.mockResolvedValue([
    order({
      requestStatus: 'shipped',
      vendor: {
        id: 'vendor-secret',
        tracking: ['https://tracking.example/1', 'javascript:alert(1)'],
        lines: [
          {
            status: {
              messages: {
                carrier_name: 'Carrier',
                tracking_id: 'package-1',
                tracking_urls: ['https://tracking.example/1'],
              },
            },
          },
          { carrier: 'Other carrier', tracking_id: 'package-2' },
        ],
        costs: { total: 99 },
      },
    }),
  ]);
  const response = await openOrder();
  const body = await response.json();
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(body.order).toMatchObject({
    delivery: {
      name: 'Gift Recipient',
      street1: 'Example Street 4',
      city: 'Lisbon',
      postcode: '1000-001',
      countryCode: 'PT',
    },
    proof: {
      version: 3,
      sourcePageCount: 34,
      normalizedPageCount: 34,
      addedBlankPages: 0,
      interiorUrl: `/api/print-orders/${id}/proof/3/interior`,
      coverUrl: `/api/print-orders/${id}/proof/3/cover`,
    },
    reviewDeadline: null,
    status: 'shipped',
    tracking: [
      { number: 'package-1', carrier: 'Carrier', url: 'https://tracking.example/1' },
      { number: 'package-2', carrier: 'Other carrier', url: null },
    ],
  });
  expect(JSON.stringify(body)).not.toMatch(
    /999999999|000000000|recipient@example.test|internal-account|vendor-secret|print-proof-bucket/,
  );
  expect(mockSign).not.toHaveBeenCalled();
});

it('shows the durable review deadline and allows deliberate approval of the exact available proof only', async () => {
  const deadline = '2099-12-02T11:00:00.000Z';
  const review = {
    proofIdentity: proofReviewIdentity(order(), manualProof),
    deadline,
    sentAt: '2099-12-01T11:00:00.000Z',
    durationHours: 24,
    automaticLuluRelease: false,
  };
  mockRows.mockResolvedValue([order({ proofReviews: { [3]: review } })]);
  expect((await (await openOrder()).json()).order).toMatchObject({
    reviewDeadline: deadline,
    reviewStatus: 'awaiting_response',
    reviewDurationHours: 24,
    canApproveProof: true,
  });
  mockRows.mockResolvedValue([
    order({ proofReviews: { [3]: { ...review, proofIdentity: 'a'.repeat(64) } } }),
  ]);
  expect((await (await openOrder()).json()).order.canApproveProof).toBe(false);
  mockRows.mockResolvedValue([
    order({ proofReviews: { [3]: review }, holdReason: 'internal review' }),
  ]);
  expect((await (await openOrder()).json()).order.canApproveProof).toBe(false);
});

it('keeps pre-release delivery estimates off the customer order until the supplier order was placed', async () => {
  const estimatedArrival = { earliest: '2026-12-05', latest: '2026-12-08' };
  const quote = {
    confirmationId: revision,
    shippingLevel: 'TRACKED',
    podPackageId: LULU_SKUS.paperback,
    totalEur: 20,
    perCopyEur: 20,
    estimatedArrival,
  };
  mockRows.mockResolvedValue([order({ provider: 'lulu', quote })]);
  expect((await (await openOrder()).json()).order.estimatedArrival).toBeNull();
  mockRows.mockResolvedValue([
    order({ provider: 'lulu', quote, fulfillmentStatus: 'submitted', vendor: { id: 'vendor' } }),
  ]);
  expect((await (await openOrder()).json()).order.estimatedArrival).toEqual(estimatedArrival);
});

it('derives the pending release plan from the paid order policy and live automation setting', async () => {
  const pending = order({
    provider: 'lulu',
    fulfillmentStatus: 'preparing',
    proof: null,
    proofSentAt: null,
    printingOptions: {
      receiptPolicy: { provider: 'lulu', automaticFulfillment: true, proofReviewHours: 24 },
    },
    automaticReleaseEnabled: true,
  });
  mockRows.mockResolvedValue([pending]);
  expect((await (await openOrder()).json()).order).toMatchObject({
    releasePlan: 'automatic',
    reviewDurationHours: 24,
  });
  mockRows.mockResolvedValue([{ ...pending, automaticReleaseEnabled: false }]);
  expect((await (await openOrder()).json()).order.releasePlan).toBe('team');
  mockRows.mockResolvedValue([{ ...pending, fulfillmentStatus: 'held' }]);
  expect((await (await openOrder()).json()).order.releasePlan).toBeNull();
  mockRows.mockResolvedValue([{ ...pending, fulfillmentStatus: 'submitting' }]);
  expect((await (await openOrder()).json()).order.releasePlan).toBeNull();
});

it('keeps normalized supplier pages distinct from the original A5 and square proof interiors', async () => {
  for (const square of [false, true]) {
    const binding = square ? 'hardcover' : 'paperback';
    const podPackageId = square ? PREMIUM_SQUARE_PACKAGE : LULU_SKUS.paperback;
    const interior = asset('interior', 'lulu', binding);
    mockRows.mockResolvedValue([
      order({
        binding,
        isSquare: square,
        printingOptions: square
          ? {
              premiumEdition: {
                profile: 'premium_square_casewrap',
                podPackageId,
                pageCount: 33,
                luluEnvironment: 'sandbox',
                premiumBook: {
                  version: 1,
                  state: 'published',
                  type: 'premium_children',
                  revision,
                  manifest: {
                    key: 'manifest.json',
                    generation: '1',
                    sha256: 'a'.repeat(64),
                    bytes: 1,
                  },
                },
              },
            }
          : {},
        provider: 'lulu',
        proof: {
          ...manualProof,
          interior,
          cover: asset('cover', 'lulu', binding),
          ...(square ? { squareLuluValidated: true } : { a5LuluValidated: true }),
          pageCount: 33,
          sourcePageCount: 33,
          normalizedPageCount: 34,
          addedBlankPages: 1,
          podPackageId,
          interiorValidationId: 'interior-accepted',
          coverValidationId: 'cover-accepted',
          coverDimensions: { width: 1368, height: 738 },
        },
        quote: {
          confirmationId: revision,
          totalEur: 20,
          perCopyEur: 20,
          podPackageId,
          normalizedPageCount: 34,
          shippingLevel: 'TRACKED',
        },
      }),
    ]);
    const response = await openOrder();
    expect((await response.json()).order).toMatchObject({
      product: square ? 'square' : 'a5',
      status: 'proof_ready',
      proof: { sourcePageCount: 33, normalizedPageCount: 34, addedBlankPages: 1 },
    });
    expect((await openProof()).headers.get('Location')).toBe(signedUrl);
    expect(mockSign).toHaveBeenLastCalledWith(
      interior,
      expect.objectContaining({ orderId: id, storyId, runId, provider: 'lulu', binding }),
      'interior',
      300_000,
    );
  }
});

it.each([
  { proofSentAt: null },
  { proof: { ...manualProof, qaPassed: false } },
  { proof: { ...manualProof, qaCriticalCount: 1 } },
  { proof: { luluPreparation: { interior: manualProof.interior, pageCount: 34 } } },
  { proof: { ...manualProof, cover: { ...manualProof.cover, object: 'other-order/cover.pdf' } } },
  {
    provider: 'lulu',
    proof: { ...manualProof, cover: asset('cover', 'lulu'), interior: asset('interior', 'lulu') },
  },
])(
  'does not present an unconfirmed, failed, malformed or unvalidated file pair as ready',
  async (changes) => {
    mockRows.mockResolvedValue([order(changes)]);
    expect((await (await list()).json()).orders[0].status).toBe('on_hold');
    expect((await (await openOrder()).json()).order).toMatchObject({
      status: 'on_hold',
      proof: null,
    });
    expect((await openProof()).status).toBe(404);
    expect(mockSign).not.toHaveBeenCalled();
  },
);

it.each(['submitted', 'manual_sent'])(
  'shows %s after the order goes to the printer',
  async (fulfillmentStatus) => {
    mockRows.mockResolvedValue([order({ fulfillmentStatus })]);
    expect((await (await list()).json()).orders[0].status).toBe('sent_to_printer');
  },
);

it('returns no authenticated data or signed files to signed-out or non-entitled accounts', async () => {
  mockAuth.mockResolvedValue({ userId: null });
  for (const response of [await list(), await openOrder(), await openProof()]) {
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Location')).toBeNull();
  }
  expect(mockRows).not.toHaveBeenCalled();
  mockAuth.mockResolvedValue({ userId: 'clerk_non_purchaser' });
  mockAuthor.mockResolvedValue({ authorId: revision });
  mockRows.mockResolvedValue([]);
  await expect((await list()).json()).resolves.toEqual({ orders: [] });
  for (const response of [await openOrder(), await openProof()]) {
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Location')).toBeNull();
  }
  expect(mockSign).not.toHaveBeenCalled();
});

it('renews only the exact current proof version on each download and survives a replacement race', async () => {
  expect((await openOrder('malformed-id')).status).toBe(404);
  expect((await openProof('0')).status).toBe(404);
  expect((await openProof('2')).status).toBe(404);
  expect((await openProof('3', 'unknown')).status).toBe(404);
  expect(mockSign).not.toHaveBeenCalled();

  mockSign.mockResolvedValueOnce(signedUrl).mockResolvedValueOnce(signedUrl + '-renewed');
  const first = await openProof('3', 'cover');
  expect(first.status).toBe(307);
  expect(first.headers.get('Location')).toBe(signedUrl);
  expect(first.headers.get('Cache-Control')).toBe('private, no-store');
  expect((await openProof('3', 'cover')).headers.get('Location')).toBe(signedUrl + '-renewed');

  mockRows.mockResolvedValueOnce([order()]).mockResolvedValueOnce([order({ proofVersion: 4 })]);
  const stale = await openProof();
  expect(stale.status).toBe(404);
  expect(stale.headers.get('Location')).toBeNull();
});

it('returns browser visitors to the localized order when a proof goes stale', async () => {
  const browser = new Request(`${request.url}?locale=pt-PT`, {
    headers: { Accept: 'text/html,application/xhtml+xml' },
  });
  const response = await download(browser, {
    params: Promise.resolve({ id, version: '2', kind: 'interior' }),
  });
  expect(response.status).toBe(307);
  expect(response.headers.get('Location')).toBe(`/pt-PT/print-orders/${id}?proof=unavailable`);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(response.headers.get('Vary')).toBe('Accept');
  expect(mockSign).not.toHaveBeenCalled();
});

it('returns signed-out browser visitors to the localized order after sign-in', async () => {
  mockAuth.mockResolvedValue({ userId: null });
  const browser = new Request(`${request.url}?locale=de-DE`, {
    headers: { Accept: 'text/html' },
  });
  const response = await download(browser, {
    params: Promise.resolve({ id, version: '3', kind: 'cover' }),
  });
  expect(response.status).toBe(307);
  const destination = new URL(response.headers.get('Location')!, request.url);
  expect(destination.pathname).toBe('/de-DE/sign-in');
  expect(destination.searchParams.get('redirect')).toBe(`/de-DE/print-orders/${id}`);
  expect(destination.searchParams.get('auth_mode')).toBe('sign-in');
  expect(mockSign).not.toHaveBeenCalled();
});

it('keeps failure redirects local and preserves JSON errors for API callers', async () => {
  mockSign.mockRejectedValue(new Error('Signing failed'));
  const api = await openProof();
  expect(api.status).toBe(503);
  expect(api.headers.get('Location')).toBeNull();
  expect(api.headers.get('Cache-Control')).toBe('private, no-store');
  const browser = new Request(
    'https://external.test/download?locale=%2F%2Fexternal.test&redirect=//evil.test',
    {
      headers: { Accept: 'text/html' },
    },
  );
  const response = await download(browser, {
    params: Promise.resolve({ id, version: '3', kind: 'interior' }),
  });
  expect(response.status).toBe(307);
  expect(response.headers.get('Location')).toBe(`/en-US/print-orders/${id}?proof=unavailable`);
});
