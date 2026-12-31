/** @jest-environment node */

const mockSubmit = jest.fn();
const mockQuote = jest.fn();
const mockWrite = jest.fn();
const mockWriteWhere = jest.fn();
const mockFind = jest.fn();
const mockCancel = jest.fn();
const mockGetJob = jest.fn();
const mockGetJobCosts = jest.fn();
const mockReadOrder = jest.fn();
const mockOrderNumberLookup = jest.fn();
const mockRender = jest.fn();
const mockRecheck = jest.fn();
const mockDimensions = jest.fn();
const mockValidate = jest.fn();
const mockValidateDetailed = jest.fn();
const mockVerifyProof = jest.fn();
const mockEnsureAvailable = jest.fn();
const mockReadBookManifest = jest.fn();
const mockHasPurchaserPrintPayment = jest.fn();
const mockPurchaserDelivery = jest.fn();
let mockCeiling = '20';
let mockAutomatic = false;
let mockProvider = 'lulu';
let mockProofReviewHours = 24;
let mockCurrentOrder: ReturnType<typeof order> | undefined;
let mockReleaseCandidates: (() => ReturnType<typeof order>[]) | undefined;
let mockPublishedStory: unknown;
let mockDispatchOptions: unknown;

function mockWriter() {
  return {
    set: (values: object) => {
      mockWrite(values);
      return {
        where: (condition: unknown) => ({
          returning: async () => {
            if (mockWriteWhere(condition) === false) return [];
            if (mockCurrentOrder)
              mockCurrentOrder.fulfillment = { ...mockCurrentOrder.fulfillment, ...values };
            return [mockCurrentOrder?.fulfillment ?? { ...fulfillment, ...values }];
          },
        }),
      };
    },
  };
}

jest.mock('@/db', () => ({
  db: {
    update: () => mockWriter(),
    select: (selection?: { countries?: unknown }) => ({
      from: () => ({
        where: async () => [{ countries: ['PT'] }],
        innerJoin: () => ({
          where: () => {
            if (selection?.countries) throw new Error('Unexpected order lookup');
            mockReadOrder();
            const limit = () => mockReleaseCandidates?.() ?? [];
            return Object.assign([mockCurrentOrder], { limit, orderBy: () => ({ limit }) });
          },
        }),
      }),
    }),
    transaction: async (callback: (tx: unknown) => unknown) =>
      callback({
        execute: async () => undefined,
        update: (table: object) =>
          table === printRequests
            ? {
                set: (values: { printingOptions: unknown }) => {
                  mockDispatchOptions = values.printingOptions;
                  return {
                    where: () => ({
                      returning: async () => [{ ...mockCurrentOrder?.request, ...values }],
                    }),
                  };
                },
              }
            : mockWriter(),
        select: (selection?: { conflictingPrintRequestId?: unknown }) => ({
          from: (table: object) => ({
            where: (condition: unknown) => ({
              for: async (lock: unknown) => {
                if (table === partners)
                  return [
                    {
                      id,
                      name: 'Sample',
                      email: 'print@example.test',
                      status: 'active',
                      type: 'printer',
                    },
                  ];
                if (table === authors) return mockPurchaserDelivery(condition, lock) ?? [];
                if (table === stories) return [mockPublishedStory];
                return [{ max: mockCeiling, provider: mockProvider, automatic: mockAutomatic }];
              },
              limit: () => {
                if (!selection?.conflictingPrintRequestId) throw new Error('Unexpected lookup');
                return mockOrderNumberLookup();
              },
            }),
          }),
        }),
      }),
  },
}));
jest.mock('./checkout', () => ({
  getPrintSettings: async () => ({
    maxEurPerCopy: Number(mockCeiling),
    proofReviewHours: mockProofReviewHours,
    automaticLuluRelease: mockProvider === 'lulu' && mockAutomatic,
  }),
}));
jest.mock('./purchaser-orders', () => ({
  hasPurchaserPrintPayment: (...args: unknown[]) => mockHasPurchaserPrintPayment(...args),
}));
jest.mock('@/lib/lulu/client', () => ({
  luluConfigured: () => true,
  submitLuluJob: (...args: unknown[]) => mockSubmit(...args),
  LuluAuthenticationError: jest.requireActual('@/lib/lulu/client').LuluAuthenticationError,
  LuluHttpError: class extends Error {
    constructor(
      public status: number,
      public detail?: string,
    ) {
      super('LULU_HTTP_' + status);
    }
  },
  LuluValidationError: class extends Error {
    constructor(
      public code: string,
      public detail?: string,
    ) {
      super(code);
    }
  },
  quoteLuluOrderOptions: (...args: unknown[]) => mockQuote(...args),
  findLuluJob: (...args: unknown[]) => mockFind(...args),
  getLuluJob: (...args: unknown[]) => mockGetJob(...args),
  getLuluJobCosts: (...args: unknown[]) => mockGetJobCosts(...args),
  cancelLuluJob: (...args: unknown[]) => mockCancel(...args),
  getLuluCoverDimensions: (...args: unknown[]) => mockDimensions(...args),
  validateLuluFile: (...args: unknown[]) => mockValidate(...args),
  validateLuluFileDetailed: (...args: unknown[]) => mockValidateDetailed(...args),
}));
jest.mock('./proof', () => ({
  assetFile: jest.fn(),
  renderOrderProof: (...args: unknown[]) => mockRender(...args),
  recheckOrderProof: (...args: unknown[]) => mockRecheck(...args),
  verifyProofFile: (...args: unknown[]) => mockVerifyProof(...args),
  ensureProofFileAvailable: (...args: unknown[]) => mockEnsureAvailable(...args),
  signedProofLink: jest.fn(async () => 'https://storage.test/signed'),
}));
jest.mock('@/config/environment', () => ({
  getEnvironmentConfig: () => ({
    admin: { apiUrl: 'https://admin.test', apiKey: 'admin-key' },
    notification: { engineUrl: 'https://notify.test', apiKey: 'notification-key' },
  }),
}));
jest.mock('@/lib/premium-children-book/storage', () => ({
  loadPublishedPremiumBook: (...args: unknown[]) => mockReadBookManifest(...args),
}));

import { authors, printRequests, stories, partners } from '@/db/schema';
import { PgDialect } from 'drizzle-orm/pg-core';
import { LuluAuthenticationError, LuluHttpError } from '@/lib/lulu/client';
import { LULU_SKUS } from '@/lib/lulu/products';
import { PREMIUM_SQUARE_PACKAGE } from './premium-edition';
import { LuluAddressReviewError } from '@/lib/lulu/address-review';
import {
  cancelSubmittedLuluOrder,
  correctSquareEdition,
  correctPrintShipping,
  forceAcceptLayout,
  preparePrintOrderNow,
  printOrderView,
  processPrintProof,
  recheckLayout,
  reviewLayout,
  queuePrintPreparation,
  recordPrintProofReply,
  recordPurchaserPrintProofDecision,
  reconcileLuluWebhook,
  reconcilePrintOrder,
  refreshPrintShipping,
  releaseApprovedLuluOrder,
  releaseDueLuluOrders,
  reserveManualPrint,
  revisePrintProof,
  selectPrintShipping,
  setPrintHold,
  submitPrintOrder,
} from './fulfillment';
import type { PrintQuote } from './contracts';
import { printerEmailDefaults, printerMessage } from './printer-message';
import { signedProofLink } from './proof';
import { reviewedProof, type CompletedProof } from './proof-validation';
import { getPrintProofReview, proofReviewIdentity } from './proof-review';

const id = '32c3cb83-00c2-4933-972b-916ec8065f18';
const orderNumber = '32C3CB83';
const confirmationId = 'b53517fe-a406-493b-bda7-9cad123bd371';
const approval = { confirmationId, confirmedTotalEur: 30, proofVersion: 1, checkedInbox: true };
const express = { shippingLevel: 'EXPRESS', totalEur: 30 };
const proofFile = { bucket: 'b', object: 'o', generation: '1', sha256: 'a'.repeat(64), size: 55 };
const proof = {
  interior: proofFile,
  cover: proofFile,
  pageCount: 48,
  qaPassed: true,
  qaCriticalCount: 0,
  issues: [],
};
const shippingSnapshot = {
  name: 'Receiver',
  street1: 'Example 1',
  city: 'Lisbon',
  postcode: '1000-001',
  country_code: 'PT',
  phone_number: '123456789',
  email: 'receiver@example.test',
};
const emailVariables = {
  email: 'owner@example.test',
  name: 'Owner',
  OrderNumber: orderNumber,
  OrderDate: '2026-11-21',
  CreditCost: 10,
  numberOfCopies: 2,
  storyTitle: 'Title',
  CoverImageURL: '',
  line1: '',
  line2: '',
  city: '',
  stateRegion: '',
  postalCode: '',
  country: '',
  phone: '',
  listenURL: 'https://mythoria.test/stories/listen',
  contactURL: 'https://mythoria.test/contact',
  language: 'en-US',
};
const fulfillment = {
  status: 'proof_ready',
  printerAssignment: { id, name: 'Sample', email: 'print@example.test' },
  provider: 'lulu',
  binding: 'paperback',
  proofSentAt: new Date(),
  proofVersion: 1,
  creditsSpent: 0,
  proof: {
    ...proof,
    podPackageId: LULU_SKUS.paperback,
    interiorValidationId: '111',
    coverValidationId: '222',
    sourcePageCount: 48,
    normalizedPageCount: 48,
    addedBlankPages: 0,
    coverDimensions: { width: 868, height: 613 },
  },
  copies: 2,
  runId: id,
  holdReason: null as string | null,
  updatedAt: new Date(),
  vendor: null,
  luluExternalId: null as string | null,
  quote: {
    confirmationId,
    podPackageId: LULU_SKUS.paperback as string,
    ...express,
    perCopyEur: 15,
    options: [{ ...express, perCopyEur: 15 }],
    cheapestShippingLevel: express.shippingLevel,
  } as PrintQuote,
  shippingSnapshot,
  emailVariables,
};

type FulfillmentOverrides = Partial<Omit<typeof fulfillment, 'proof'> & { proof: CompletedProof }>;

function order(overrides: FulfillmentOverrides = {}) {
  return {
    fulfillment: {
      ...fulfillment,
      ...overrides,
      proofReviews:
        overrides.creditsSpent || overrides.proofSentAt === null
          ? {}
          : {
              1: {
                sentAt: fulfillment.proofSentAt.toISOString(),
                approvedAt: fulfillment.proofSentAt.toISOString(),
                deadline: new Date(fulfillment.proofSentAt.getTime() + 86400000).toISOString(),
                durationHours: 24,
                automaticLuluRelease: false,
                proofIdentity: proofReviewIdentity(fulfillment, proof),
              },
            },
    },
    request: { id, storyId: id, status: 'requested' },
  } as unknown as Parameters<typeof submitPrintOrder>[0];
}

function squareOrder(overrides: FulfillmentOverrides = {}, pageCount = 32) {
  const value = order({
    binding: 'hardcover',
    proof: {
      ...proof,
      pageCount,
      ...{
        podPackageId: PREMIUM_SQUARE_PACKAGE,
        interiorValidationId: '111',
        coverValidationId: '222',
        sourcePageCount: pageCount,
        normalizedPageCount: pageCount,
        addedBlankPages: 0,
        coverDimensions: { width: 1368, height: 738 },
        squareLuluValidated: true as const,
      },
    },
    quote: { ...fulfillment.quote, podPackageId: PREMIUM_SQUARE_PACKAGE },
    ...overrides,
  });
  value.request.printingOptions = {
    premiumEdition: {
      profile: 'premium_square_casewrap',
      podPackageId: PREMIUM_SQUARE_PACKAGE,
      pageCount,
      luluEnvironment: 'sandbox',
      premiumBook: {
        version: 1,
        type: 'premium_children',
        state: 'published',
        revision: id,
        manifest: {
          key: `${id}/premium/revisions/${id}/manifest.json`,
          generation: '1',
          sha256: 'a'.repeat(64),
          bytes: 250,
        },
      },
    },
  };
  return value;
}

it('keeps the order and remaining preview when one Admin link fails without logging credentials', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    jest
      .mocked(signedProofLink)
      .mockRejectedValueOnce(Object.assign(new Error('sensitive URL'), { name: 'SigningError' }));
    const view = await printOrderView(order());
    expect(view).toMatchObject({
      status: 'proof_ready',
      proofVersion: 1,
      proof: { interiorUrl: null, coverUrl: 'https://storage.test/signed', qaPassed: true },
    });
    expect(log).toHaveBeenCalledWith('[PrintOrder] Admin PDF preview unavailable', {
      kind: 'interior',
      proofVersion: 1,
      reason: 'signing_failed',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive URL');
  } finally {
    log.mockRestore();
  }
});

describe('Local printer email drafting', () => {
  const southSpirit = { id, name: 'South Spirit', email: 'general@example.test' };
  const draft = { subject: 'Print request', bodyText: '', proofVersion: 1 };

  it('defaults South Spirit to pickup and excludes the recipient details from the pickup draft', async () => {
    const paid = order({ provider: 'manual', printerAssignment: southSpirit });
    const view = await printOrderView(paid);
    const defaults = view.printerEmailDefaults!;
    expect(defaults.deliveryMethod).toBe('pickup');
    expect(defaults.pickup).toContain(
      'Boa tarde,\n\nVenho solicitar a impressão do livro que envio em anexo.',
    );
    expect(defaults.pickup).toContain('A5 vertical, com o "vinca estética"');
    expect(defaults.pickup).toContain('Exemplares: 2 · capa mole');
    expect(defaults.pickup).toContain('disponível para levantamento.');
    expect(defaults.pickup).toMatch(/Obrigado,$/);
    for (const recipientValue of [
      shippingSnapshot.name,
      shippingSnapshot.street1,
      shippingSnapshot.email,
      shippingSnapshot.phone_number,
    ]) {
      expect(defaults.pickup).not.toContain(recipientValue);
      expect(defaults.ship).toContain(recipientValue);
    }
    expect(
      printerEmailDefaults(paid, proof, { ...southSpirit, name: 'Other South Spirit' }, false)
        .deliveryMethod,
    ).toBe('ship');
    expect(
      printerEmailDefaults(paid, proof, { ...southSpirit, name: 'SouthSpirit' }, false)
        .deliveryMethod,
    ).toBe('pickup');
  });

  it('describes the actual square format and uses links for large files', () => {
    const staff = squareOrder({ provider: 'manual' });
    const largeProof = {
      ...proof,
      pageCount: 32,
      interior: { ...proof.interior, size: 18 * 1024 * 1024 },
    };
    const { pickup } = printerEmailDefaults(staff, largeProof, southSpirit, true);
    expect(pickup).toContain('através das ligações abaixo');
    expect(pickup).toContain('quadrado (216 × 216 mm), com capa dura');
    expect(pickup).toContain('Páginas: 32');
    expect(pickup).not.toContain('A5 vertical');
  });

  it('uses the edited text exactly and binds that text and the selected method to the preview', () => {
    const paid = order({ provider: 'manual', printerAssignment: southSpirit });
    const edit = {
      ...draft,
      bodyText: '  Texto revisto.\n\nObrigado,\n',
      deliveryMethod: 'pickup' as const,
    };
    const preview = printerMessage(paid, proof, edit, false);
    expect(preview.bodyText).toBe(edit.bodyText);
    expect(preview.bodyText).not.toContain(shippingSnapshot.email);
    expect(
      printerMessage(paid, proof, { ...edit, deliveryMethod: 'ship' }, false).previewId,
    ).not.toBe(preview.previewId);
    expect(
      printerMessage(paid, proof, { ...edit, bodyText: 'Texto atualizado' }, false).previewId,
    ).not.toBe(preview.previewId);
    expect(printerMessage(paid, proof, draft, false).bodyText).toContain(shippingSnapshot.email);
    expect(() => printerMessage(paid, proof, { ...edit, bodyText: ' \n ' }, false)).toThrow(
      'Enter a message for the printer.',
    );
  });
});

describe('Print inbox evidence', () => {
  const purchasedAt = new Date('2026-11-21T11:00:00Z');
  const proofSentAt = new Date('2026-11-21T13:00:00Z');
  const reply = {
    proofVersion: 1,
    senderEmail: 'Owner@Example.test',
    messageId: 'message-1',
    receivedAt: '2026-11-21T14:00:00Z',
    disposition: 'objection' as const,
  };

  function paidOrder(overrides: FulfillmentOverrides = {}) {
    const paid = order({ creditsSpent: 10, proofSentAt, ...overrides });
    paid.request.authorId = id;
    paid.request.status = 'requested';
    paid.request.requestedAt = purchasedAt;
    paid.fulfillment.authorId = id;
    paid.fulfillment.ticketId = id;
    return paid;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockWriteWhere.mockReset();
    mockHasPurchaserPrintPayment.mockReset().mockResolvedValue(true);
    mockPurchaserDelivery.mockReset();
    mockOrderNumberLookup.mockResolvedValue([]);
    mockCurrentOrder = paidOrder();
  });
  afterEach(() => jest.restoreAllMocks());

  it('places an objection hold and rejects release of the current proof', async () => {
    const current = mockCurrentOrder!;
    await expect(recordPrintProofReply(current, reply)).resolves.toEqual({
      outcome: 'hold_applied',
      proofVersion: 1,
    });
    expect(mockHasPurchaserPrintPayment).toHaveBeenCalledWith(id, id);
    expect(current.fulfillment).toMatchObject({
      proofVersion: 1,
      status: 'held',
      holdReason: expect.stringContaining('purchaser reported a problem'),
    });
    await expect(submitPrintOrder(current, approval, 'staff@example.test')).rejects.toMatchObject({
      code: 'print_not_approved',
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('prevents a release already being reviewed when the inbox hold commits first', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      LULU_PAPERBACK_POD_PACKAGE_ID: LULU_SKUS.paperback,
    });
    const snapshot = paidOrder();
    snapshot.fulfillment.proofReviews = {
      1: {
        sentAt: proofSentAt.toISOString(),
        approvedAt: proofSentAt.toISOString(),
        deadline: new Date(proofSentAt.getTime() + 86400000).toISOString(),
        durationHours: 24,
        automaticLuluRelease: false,
        proofIdentity: proofReviewIdentity(snapshot.fulfillment, proof),
      },
    };
    const current = mockCurrentOrder!;
    mockQuote.mockImplementationOnce(async () => {
      await expect(recordPrintProofReply(current, reply)).resolves.toMatchObject({
        outcome: 'hold_applied',
      });
      mockWriteWhere.mockImplementationOnce((condition) => {
        const { params } = new PgDialect().sqlToQuery(condition);
        expect(params).toContain(snapshot.fulfillment.updatedAt.toISOString());
        expect(params).toContain('proof_ready');
        return params.includes(current.fulfillment.status);
      });
      return { cheapest: express, options: [express] };
    });

    await expect(submitPrintOrder(snapshot, approval, 'staff@example.test')).rejects.toMatchObject({
      code: 'stale_print_attempt',
    });
    expect(current.fulfillment.status).toBe('held');
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('preserves the original objection receipt after a manager clears the hold and revises the proof', async () => {
    const current = mockCurrentOrder!;
    await recordPrintProofReply(current, reply);
    await setPrintHold(current, null);
    await revisePrintProof(current, 'manual');
    mockWrite.mockClear();
    await expect(recordPrintProofReply(current, reply)).resolves.toEqual({
      outcome: 'hold_applied',
      proofVersion: 1,
      duplicate: true,
    });
    await expect(
      recordPrintProofReply(current, { ...reply, disposition: 'cancellation' }),
    ).resolves.toMatchObject({ outcome: 'triage', reason: 'message_conflict' });
    expect(current.fulfillment).toMatchObject({ status: 'pending', proofVersion: 2 });
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('records approval as evidence and retains a pre-existing hold reason for an objection', async () => {
    const current = paidOrder({ status: 'held', holdReason: 'Delivery information needs review.' });
    mockCurrentOrder = current;
    await expect(
      recordPrintProofReply(current, { ...reply, disposition: 'approval' }),
    ).resolves.toEqual({ outcome: 'evidence_only', proofVersion: 1 });
    expect(mockWrite).not.toHaveBeenCalled();
    await expect(recordPrintProofReply(current, reply)).resolves.toEqual({
      outcome: 'already_held',
      proofVersion: 1,
    });
    expect(current.fulfillment.holdReason).toBe('Delivery information needs review.');
  });

  it('routes stale proof, incorrect purchaser, and missing payment to triage', async () => {
    const current = mockCurrentOrder!;
    await expect(
      recordPrintProofReply(current, { ...reply, senderEmail: shippingSnapshot.email }),
    ).resolves.toMatchObject({ outcome: 'triage', reason: 'purchaser_mismatch' });
    await expect(
      recordPrintProofReply(current, { ...reply, proofVersion: 2 }),
    ).resolves.toMatchObject({ outcome: 'triage', reason: 'proof_changed' });
    await expect(
      recordPrintProofReply(current, { ...reply, receivedAt: '2026-11-21T12:00:00Z' }),
    ).resolves.toMatchObject({ outcome: 'triage', reason: 'reply_before_proof' });
    mockHasPurchaserPrintPayment.mockResolvedValue(false);
    await expect(recordPrintProofReply(current, reply)).resolves.toMatchObject({
      outcome: 'triage',
      reason: 'order_not_customer',
    });
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it.each(['cancellation', 'address_correction'] as const)(
    'protects a paid order before proof email when the purchaser requests %s',
    async (disposition) => {
      const current = paidOrder({ status: 'pending' });
      current.fulfillment.proofSentAt = null;
      current.fulfillment.proof = null;
      mockCurrentOrder = current;
      await expect(recordPrintProofReply(current, reply)).resolves.toMatchObject({
        outcome: 'triage',
        reason: 'proof_not_sent',
      });
      await expect(
        recordPrintProofReply(current, {
          ...reply,
          receivedAt: '2026-11-21T10:00:00Z',
          disposition,
        }),
      ).resolves.toMatchObject({ outcome: 'triage', reason: 'reply_before_order' });
      await expect(recordPrintProofReply(current, { ...reply, disposition })).resolves.toEqual({
        outcome: 'hold_applied',
        proofVersion: 1,
      });
      expect(mockWrite).toHaveBeenCalledTimes(1);
      mockWriteWhere.mockImplementationOnce((condition) => {
        const { sql, params } = new PgDialect().sqlToQuery(condition);
        expect(sql).toContain('"hold_reason" is null');
        expect(params).toEqual(expect.arrayContaining(['pending', 'preparing']));
        return false;
      });
      await expect(processPrintProof(id)).resolves.toMatchObject({
        fulfillment: { status: 'held' },
      });
      expect(mockRender).not.toHaveBeenCalled();
      await setPrintHold(current, null);
      await revisePrintProof(current, 'manual');
      await expect(recordPrintProofReply(current, { ...reply, disposition })).resolves.toEqual({
        outcome: 'hold_applied',
        proofVersion: 1,
        duplicate: true,
      });
      expect(current.fulfillment).toMatchObject({ status: 'pending', proofVersion: 2 });
    },
  );

  it('routes an in-flight preparation or a concurrent release to a manager without changing it', async () => {
    const previous = paidOrder({ status: 'pending' });
    const preparing = paidOrder({ status: 'preparing' });
    preparing.fulfillment.leaseId = id;
    mockWriteWhere.mockImplementationOnce((condition) => {
      const { sql, params } = new PgDialect().sqlToQuery(condition);
      expect(sql).toContain('"lease_id" is null');
      expect(params).toContain('pending');
      mockCurrentOrder = preparing;
      return false;
    });
    await expect(
      recordPrintProofReply(previous, { ...reply, disposition: 'cancellation' }),
    ).resolves.toMatchObject({ outcome: 'triage', reason: 'fulfillment_locked' });
    expect(preparing.fulfillment).toMatchObject({ status: 'preparing', leaseId: id });

    const ready = paidOrder();
    const submitting = paidOrder({ status: 'submitting' });
    mockWriteWhere.mockImplementationOnce(() => {
      mockCurrentOrder = submitting;
      return false;
    });
    await expect(recordPrintProofReply(ready, reply)).resolves.toMatchObject({
      outcome: 'triage',
      reason: 'fulfillment_locked',
    });
    expect(submitting.fulfillment.holdReason).toBeNull();
  });
});

describe('Lulu release safety', () => {
  beforeEach(() => {
    mockHasPurchaserPrintPayment.mockResolvedValue(true);
  });
  beforeEach(() => {
    jest.clearAllMocks();
    mockWriteWhere.mockReset();
    mockRender.mockReset();
    mockValidate.mockReset();
    mockValidateDetailed.mockImplementation(async (kind, options, savedId, remember) => {
      const validationId = await mockValidate(kind, options, savedId, remember);
      return {
        id: validationId,
        sourcePageCount: options.pageCount,
        normalizedPageCount: options.pageCount,
        addedBlankPages: 0,
        warnings: [],
      };
    });
    mockReadBookManifest.mockReset();
    mockCeiling = '20';
    mockCurrentOrder = undefined;
    mockPublishedStory = undefined;
    mockDispatchOptions = undefined;
    mockOrderNumberLookup.mockResolvedValue([]);
    mockQuote.mockResolvedValue({ cheapest: express, options: [express] });
    mockGetJobCosts.mockResolvedValue({
      currency: 'EUR',
      total: 30,
      amountExclTax: '25.00',
      fees: [],
    });
    jest.replaceProperty(process, 'env', {
      ...process.env,
      LULU_PAPERBACK_POD_PACKAGE_ID: LULU_SKUS.paperback,
      LULU_PRINT_ENVIRONMENT: 'sandbox',
      LULU_PREMIUM_SQUARE_POD_PACKAGE_ID: PREMIUM_SQUARE_PACKAGE,
      PREMIUM_SQUARE_PRINT_APPROVAL: 'sandbox:physical-proof-fixture',
      LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES: 'PT',
    });
    delete process.env.LULU_PREMIUM_SQUARE_STAFF_PROOF_APPROVAL;
  });
  afterEach(() => jest.restoreAllMocks());

  it('rejects square release for the wrong proof version, missing validation, or a changed supplier environment', async () => {
    process.env.LULU_PRINT_ENVIRONMENT = 'production';
    const actor = 'operator@example.test';
    const approval = { confirmationId, confirmedTotalEur: 30, checkedInbox: true, proofVersion: 1 };
    await expect(
      submitPrintOrder(squareOrder(), { ...approval, proofVersion: 2 }, actor),
    ).rejects.toMatchObject({ code: 'print_not_approved' });
    await expect(
      submitPrintOrder(squareOrder(), { ...approval, checkedInbox: false }, actor),
    ).rejects.toMatchObject({ code: 'print_not_approved' });
    await expect(
      submitPrintOrder(squareOrder({ proof: { ...proof, pageCount: 32 } }), approval, actor),
    ).rejects.toMatchObject({ code: 'print_not_approved' });
    const wrongCount = squareOrder();
    wrongCount.fulfillment.proof = {
      ...(wrongCount.fulfillment.proof as typeof proof),
      pageCount: 33,
    };
    await expect(submitPrintOrder(wrongCount, approval, actor)).rejects.toMatchObject({
      code: 'print_not_approved',
    });
    await expect(submitPrintOrder(squareOrder(), approval, actor)).rejects.toMatchObject({
      code: 'square_supplier_changed',
    });
    expect(mockQuote).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('prepares a new version for manual square dispatch and requires a hold for edition corrections', async () => {
    const actor = 'operator@example.test';
    await expect(revisePrintProof(squareOrder(), 'manual')).resolves.toMatchObject({
      fulfillment: { provider: 'manual', proofVersion: 2, proof: null, quote: null },
    });
    await expect(
      reserveManualPrint(
        squareOrder(),
        {
          partnerId: id,
          recipient: 'print@example.test',
          previewId: 'a'.repeat(64),
          proofVersion: 1,
          checkedInbox: true,
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'manual_print_not_ready' });
    await expect(
      correctSquareEdition(
        squareOrder(),
        {
          expectedRevision: id,
          correctedRevision: confirmationId,
          reason: 'Correct a spelling mistake',
        },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'square_correction_not_ready' });
    expect(mockWrite).toHaveBeenCalledTimes(1);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('requires emailed proof for paid square manual release and skips customer email for a staff proof', async () => {
    const actor = 'operator@example.test';
    const approval = {
      partnerId: id,
      recipient: 'print@example.test',
      previewId: 'a'.repeat(64),
      proofVersion: 1,
      checkedInbox: true as const,
    };
    const paid = squareOrder({ provider: 'manual', proofSentAt: null as never });
    await expect(reserveManualPrint(paid, approval, actor)).rejects.toMatchObject({
      code: 'manual_print_not_ready',
    });

    const staff = squareOrder({ provider: 'manual', proofSentAt: null as never, copies: 1 });
    staff.request.printingOptions = {
      ...(staff.request.printingOptions as object),
      staffProofRevision: id,
    };
    staff.fulfillment = {
      ...staff.fulfillment,
      status: 'pending',
      ticketId: id,
      proof: null,
      quote: null,
    };
    mockCurrentOrder = staff;
    mockRender.mockResolvedValue({ ...proof, pageCount: 33 });
    const email = jest.spyOn(global, 'fetch');
    const prepared = await processPrintProof(id);
    expect(mockRender).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'manual', binding: 'hardcover', premiumPageCount: 33 }),
    );
    expect(prepared.fulfillment).toMatchObject({ status: 'proof_ready', proofSentAt: null });
    expect(email).not.toHaveBeenCalled();
    expect(mockQuote).not.toHaveBeenCalled();
    await expect(reserveManualPrint(prepared, approval, actor)).resolves.toMatchObject({
      squareOrder: { proofOnly: true, copies: 1 },
    });
    expect(mockEnsureAvailable).toHaveBeenCalledTimes(2);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('prepares Lulu for a manual ticket only after customer approval for its destination', async () => {
    const paid = squareOrder({ provider: 'manual' });
    const options = paid.request.printingOptions as { premiumEdition: Record<string, unknown> };
    delete options.premiumEdition.luluEnvironment;
    delete options.premiumEdition.podPackageId;
    mockCurrentOrder = paid;
    process.env.PREMIUM_SQUARE_PRINT_APPROVAL = 'manual:manual-proof-fixture';
    await expect(revisePrintProof(paid, 'lulu')).rejects.toMatchObject({
      code: 'square_lulu_customer_unapproved',
    });
    process.env.PREMIUM_SQUARE_PRINT_APPROVAL = 'sandbox:physical-proof-fixture';
    process.env.LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES = 'ES';
    await expect(revisePrintProof(paid, 'lulu')).rejects.toMatchObject({
      code: 'square_lulu_destination_unapproved',
    });
    process.env.LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES = 'ES, PT';
    await expect(revisePrintProof(paid, 'lulu')).resolves.toMatchObject({
      fulfillment: { provider: 'lulu', status: 'pending', proofVersion: 2 },
      request: {
        printingOptions: {
          premiumEdition: {
            luluEnvironment: 'sandbox',
            podPackageId: PREMIUM_SQUARE_PACKAGE,
            premiumBook: { revision: id },
          },
        },
      },
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('rechecks customer approval at release and keeps the separate staff proof gate', async () => {
    const approval = { confirmationId, confirmedTotalEur: 30, checkedInbox: true, proofVersion: 1 };
    const actor = 'operator@example.test';
    delete process.env.LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES;
    await expect(submitPrintOrder(squareOrder(), approval, actor)).rejects.toMatchObject({
      code: 'square_lulu_destination_unapproved',
    });
    const staff = squareOrder({ copies: 1, proofSentAt: null as never });
    staff.request.printingOptions = {
      ...(staff.request.printingOptions as object),
      staffProofRevision: id,
    };
    process.env.LULU_PREMIUM_SQUARE_STAFF_PROOF_APPROVAL = 'production:pilot-fixture';
    await expect(submitPrintOrder(staff, approval, actor)).rejects.toMatchObject({
      code: 'square_lulu_staff_proof_unapproved',
    });
    expect(mockQuote).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
    process.env.LULU_PREMIUM_SQUARE_STAFF_PROOF_APPROVAL = 'sandbox:pilot-fixture';
    mockCeiling = '30';
    mockCurrentOrder = staff;
    mockSubmit.mockRejectedValueOnce(new Error('Lulu connection lost'));
    await expect(submitPrintOrder(staff, approval, actor)).resolves.toMatchObject({
      fulfillment: { status: 'uncertain' },
    });
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });

  it.each([
    [32, 34],
    [33, 33],
    [33, 34],
  ])(
    'validates a paid %i-page edition at %i pages before emailing its exact files',
    async (manuscriptPageCount, normalizedPageCount) => {
      const pageCount = 33;
      process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
      const pending = squareOrder({}, manuscriptPageCount);
      pending.fulfillment = {
        ...pending.fulfillment,
        status: 'pending',
        ticketId: id,
        proof: null,
        proofSentAt: null,
        quote: null,
      };
      mockCurrentOrder = pending;
      const request = pending.request.printingOptions as {
        premiumEdition: { premiumBook: unknown };
      };
      mockRender.mockResolvedValue({ ...proof, pageCount });
      mockDimensions.mockResolvedValue({ width: 1368, height: 738 });
      mockValidateDetailed.mockImplementation(async (_kind, _options, _existing, remember) => {
        await remember('interior');
        return {
          id: 'interior',
          sourcePageCount: pageCount,
          normalizedPageCount,
          addedBlankPages: normalizedPageCount - pageCount,
          warnings: [],
        };
      });
      mockValidate.mockImplementation(async (_kind, _options, _existing, remember) => {
        await remember('cover');
        return 'cover';
      });
      const sent = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          Response.json({ success: false, data: { deliveryStatus: 'pending' } }, { status: 202 }),
        )
        .mockResolvedValueOnce(Response.json({ success: true, data: { deliveryStatus: 'sent' } }));

      const waitingForMail = await processPrintProof(id);
      expect(waitingForMail.fulfillment).toMatchObject({ status: 'pending', proofSentAt: null });
      expect(mockValidateDetailed).toHaveBeenCalledTimes(1);
      expect(mockValidate).toHaveBeenCalledTimes(1);
      const ready = await processPrintProof(id);
      expect(ready.fulfillment).toMatchObject({
        status: 'proof_ready',
        proofSentAt: expect.any(Date),
        quote: { podPackageId: PREMIUM_SQUARE_PACKAGE, totalEur: 30 },
        proof: {
          interiorValidationId: 'interior',
          coverValidationId: 'cover',
          pageCount,
          sourcePageCount: pageCount,
          normalizedPageCount,
          addedBlankPages: normalizedPageCount - pageCount,
          squareLuluValidated: true,
        },
      });
      expect(mockRender).toHaveBeenCalledTimes(2);
      expect(mockRender).toHaveBeenLastCalledWith(
        expect.objectContaining({
          premiumBook: request.premiumEdition.premiumBook,
          premiumPageCount: pageCount,
          podPackageId: PREMIUM_SQUARE_PACKAGE,
        }),
        { width: 1368, height: 738 },
        normalizedPageCount,
      );
      expect(mockDimensions).toHaveBeenCalledWith({
        podPackageId: PREMIUM_SQUARE_PACKAGE,
        pageCount: normalizedPageCount,
      });
      expect(mockValidateDetailed).toHaveBeenCalledWith(
        'interior',
        expect.objectContaining({
          pageCount,
          podPackageId: PREMIUM_SQUARE_PACKAGE,
          requirePackageMatch: true,
        }),
        undefined,
        expect.any(Function),
      );
      expect(mockValidate).toHaveBeenCalledWith(
        'cover',
        expect.objectContaining({
          pageCount: normalizedPageCount,
          podPackageId: PREMIUM_SQUARE_PACKAGE,
          requirePackageMatch: true,
        }),
        undefined,
        expect.any(Function),
      );
      expect(mockValidateDetailed.mock.invocationCallOrder[0]).toBeLessThan(
        mockDimensions.mock.invocationCallOrder[0]!,
      );
      expect(mockDimensions.mock.invocationCallOrder[0]).toBeLessThan(
        mockRender.mock.invocationCallOrder[1]!,
      );
      expect(mockVerifyProof.mock.invocationCallOrder[1]).toBeLessThan(
        mockValidate.mock.invocationCallOrder[0]!,
      );
      expect(mockValidate.mock.invocationCallOrder[0]).toBeLessThan(
        sent.mock.invocationCallOrder[0]!,
      );
      expect(mockQuote).toHaveBeenCalledWith(
        expect.objectContaining({ pageCount: normalizedPageCount }),
      );
      expect(mockReadBookManifest).not.toHaveBeenCalled();
      expect(mockVerifyProof).toHaveBeenCalledTimes(2);
      expect(mockSubmit).not.toHaveBeenCalled();
      expect(sent).toHaveBeenCalledTimes(2);
      for (const [, init] of sent.mock.calls) {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          recipient: { email: 'owner@example.test' },
          proofVersion: 1,
          interiorGeneration: '1',
          coverGeneration: '1',
        });
      }
    },
  );

  it.each(['the preliminary render', 'the completed render'])(
    'stops before emailing or validating the cover when %s has the wrong page count',
    async (mismatch) => {
      process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
      const pending = squareOrder({}, 33);
      const wrongProof = { ...proof, pageCount: 32 };
      pending.fulfillment = {
        ...pending.fulfillment,
        status: 'pending',
        ticketId: id,
        proof: null,
        proofSentAt: null,
        quote: null,
      };
      mockCurrentOrder = pending;
      mockRender
        .mockResolvedValueOnce(
          mismatch === 'the preliminary render' ? wrongProof : { ...proof, pageCount: 33 },
        )
        .mockResolvedValueOnce(wrongProof);
      mockDimensions.mockResolvedValue({ width: 1368, height: 738 });
      mockValidateDetailed.mockResolvedValue({
        id: 'interior',
        sourcePageCount: 33,
        normalizedPageCount: 34,
        addedBlankPages: 1,
      });
      const send = jest.spyOn(global, 'fetch');

      await expect(processPrintProof(id)).resolves.toMatchObject({
        fulfillment: { status: 'manual_review', proofSentAt: null, quote: null },
      });
      expect(mockDimensions).toHaveBeenCalledTimes(Number(mismatch === 'the completed render'));
      expect(mockValidateDetailed).toHaveBeenCalledTimes(
        Number(mismatch === 'the completed render'),
      );
      expect(mockValidate).not.toHaveBeenCalled();
      expect(mockQuote).toHaveBeenCalledWith(expect.objectContaining({ pageCount: 33 }));
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each([
    [32, 32, 34],
    [33, 32, 33],
    [33, 33, 35],
  ])(
    'requires valid Lulu normalization for a %i-page edition when Lulu reports %i to %i',
    async (pageCount, sourcePageCount, normalizedPageCount) => {
      process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
      const pending = squareOrder({}, pageCount);
      pending.fulfillment = {
        ...pending.fulfillment,
        status: 'pending',
        ticketId: id,
        proof: null,
        proofSentAt: null,
        quote: null,
      };
      mockCurrentOrder = pending;
      mockRender.mockResolvedValueOnce({ ...proof, pageCount });
      mockValidateDetailed.mockResolvedValue({
        id: 'interior',
        sourcePageCount,
        normalizedPageCount,
        addedBlankPages: normalizedPageCount - pageCount,
      });
      const send = jest.spyOn(global, 'fetch');
      await expect(processPrintProof(id)).resolves.toMatchObject({
        fulfillment: { status: 'manual_review', proofSentAt: null, quote: null },
      });
      expect(mockRender).toHaveBeenCalledTimes(1);
      expect(mockDimensions).not.toHaveBeenCalled();
      expect(mockValidate).not.toHaveBeenCalled();
      expect(mockQuote).toHaveBeenCalledWith(expect.objectContaining({ pageCount: 33 }));
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('reuses each pending validation ID for its pinned PDF and emails only after cover validation completes', async () => {
    process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
    const pending = squareOrder({}, 33);
    pending.fulfillment = {
      ...pending.fulfillment,
      status: 'pending',
      ticketId: id,
      proof: null,
      proofSentAt: null,
      quote: null,
    };
    mockCurrentOrder = pending;
    mockRender.mockResolvedValue({ ...proof, pageCount: 33 });
    mockDimensions.mockResolvedValue({ width: 1368, height: 738 });
    mockValidateDetailed
      .mockImplementationOnce(async (_kind, _options, _existing, remember) => {
        await remember('interior');
        throw new Error('LULU_VALIDATION_PENDING');
      })
      .mockResolvedValueOnce({
        id: 'interior',
        sourcePageCount: 33,
        normalizedPageCount: 34,
        addedBlankPages: 1,
      });
    mockValidate
      .mockImplementationOnce(async (_kind, _options, _existing, remember) => {
        await remember('cover');
        throw new Error('LULU_VALIDATION_PENDING');
      })
      .mockResolvedValueOnce('cover');
    const send = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json({ success: true, data: { deliveryStatus: 'sent' } }));

    await expect(processPrintProof(id)).resolves.toMatchObject({
      fulfillment: { status: 'pending', proofSentAt: null, quote: null },
    });
    expect(mockDimensions).not.toHaveBeenCalled();
    await expect(processPrintProof(id)).resolves.toMatchObject({
      fulfillment: { status: 'pending', proofSentAt: null, quote: null },
    });
    expect(send).not.toHaveBeenCalled();
    expect(mockQuote).toHaveBeenCalledWith(expect.objectContaining({ pageCount: 33 }));
    await expect(processPrintProof(id)).resolves.toMatchObject({
      fulfillment: { status: 'proof_ready', proof: { squareLuluValidated: true } },
    });
    expect(mockValidateDetailed.mock.calls.map(([, , savedId]) => savedId)).toEqual([
      undefined,
      'interior',
    ]);
    expect(mockValidate.mock.calls.map(([, , savedId]) => savedId)).toEqual([undefined, 'cover']);
    expect(mockRender).toHaveBeenCalledTimes(2);
    expect(mockVerifyProof).toHaveBeenCalledTimes(2);
    expect(mockDimensions).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('refreshes an already emailed legacy square proof with a new run and proof email version', async () => {
    process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
    const pending = squareOrder({}, 33);
    pending.fulfillment = {
      ...pending.fulfillment,
      status: 'pending',
      ticketId: id,
      proof: { ...proof, pageCount: 33 },
    };
    mockCurrentOrder = pending;
    mockRender.mockResolvedValue({ ...proof, pageCount: 33 });
    mockDimensions.mockResolvedValue({ width: 1368, height: 738 });
    mockValidateDetailed.mockResolvedValue({
      id: 'interior',
      sourcePageCount: 33,
      normalizedPageCount: 34,
      addedBlankPages: 1,
    });
    mockValidate.mockResolvedValue('cover');
    const send = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json({ success: true, data: { deliveryStatus: 'sent' } }));

    const replaced = await processPrintProof(id);
    expect(replaced.fulfillment).toMatchObject({
      status: 'proof_ready',
      proofVersion: 2,
      proof: { squareLuluValidated: true },
    });
    expect(replaced.fulfillment.runId).not.toBe(id);
    expect(mockRender).toHaveBeenCalledWith(
      expect.objectContaining({ runId: replaced.fulfillment.runId }),
    );
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({
      proofVersion: 2,
      revised: true,
    });
  });

  it('binds the direct published successor under a hold and archives the previous emailed pair', async () => {
    const held = squareOrder({ status: 'held', holdReason: 'Customer reply' as never });
    mockCurrentOrder = held;
    const options = held.request.printingOptions as {
      premiumEdition: { premiumBook: Record<string, unknown> };
    };
    const replacement = {
      ...options.premiumEdition.premiumBook,
      revision: confirmationId,
      manifest: {
        key: `${id}/premium/revisions/${confirmationId}/manifest.json`,
        generation: '2',
        sha256: 'b'.repeat(64),
        bytes: 260,
      },
    };
    mockPublishedStory = { storyId: id, authorId: id, features: { premiumBook: replacement } };
    mockReadBookManifest
      .mockResolvedValueOnce({ previousRevision: 'different', format: { pageCount: 32 } })
      .mockResolvedValueOnce({ previousRevision: id, format: { pageCount: 33 } })
      .mockResolvedValueOnce({ previousRevision: id, format: { pageCount: 32 } });
    const correction = {
      expectedRevision: id,
      correctedRevision: confirmationId,
      reason: 'Spelling correction',
    };
    const actor = 'operator@example.test';
    await expect(correctSquareEdition(held, correction, actor)).rejects.toMatchObject({
      code: 'square_correction_stale',
    });
    await expect(correctSquareEdition(held, correction, actor)).rejects.toMatchObject({
      code: 'square_correction_page_count_changed',
    });
    expect(mockWrite).not.toHaveBeenCalled();
    const corrected = await correctSquareEdition(held, correction, actor);
    expect(corrected.fulfillment).toMatchObject({
      status: 'held',
      holdReason: 'Customer reply',
      proofVersion: 2,
      proof: null,
      proofSentAt: null,
      quote: null,
    });
    expect(mockDispatchOptions).toMatchObject({
      premiumEdition: { premiumBook: replacement },
      premiumRevisionHistory: [
        {
          previousEdition: { premiumBook: options.premiumEdition.premiumBook },
          replacementRevision: confirmationId,
          previousProofVersion: 1,
          previousProof: { interior: proofFile, cover: proofFile },
          actor,
          reason: correction.reason,
        },
      ],
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it.each([32, 33])(
    'releases a verified %i-page proof once and reconciles an uncertain create before retrying',
    async (pageCount) => {
      process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
      mockSubmit.mockRejectedValueOnce(new Error('Lulu connection lost'));
      const actor = 'operator@example.test';
      const approval = {
        confirmationId,
        confirmedTotalEur: 30,
        checkedInbox: true,
        proofVersion: 1,
      };
      const uncertain = await submitPrintOrder(squareOrder({}, pageCount), approval, actor);
      expect(uncertain.fulfillment.status).toBe('uncertain');
      expect(mockEnsureAvailable).toHaveBeenCalledTimes(2);
      expect(mockQuote).toHaveBeenCalledWith(expect.objectContaining({ pageCount }));
      expect(mockSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          externalId: orderNumber,
          podPackageId: PREMIUM_SQUARE_PACKAGE,
          copies: 2,
          shippingLevel: 'EXPRESS',
          interiorUrl: 'https://storage.test/signed',
          coverUrl: 'https://storage.test/signed',
        }),
      );
      await submitPrintOrder(uncertain, approval, actor);
      expect(mockSubmit).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects wrong product profiles and oversized carrier addresses before contacting Lulu', async () => {
    const actor = 'operator@example.test';
    const wrongBinding = order();
    wrongBinding.fulfillment.quote = { ...fulfillment.quote, podPackageId: LULU_SKUS.hardcover };
    await expect(submitPrintOrder(wrongBinding, approval, actor)).rejects.toMatchObject({
      code: 'lulu_print_profile_changed',
    });
    const oversized = order({ shippingSnapshot: { ...shippingSnapshot, city: 'X'.repeat(31) } });
    await expect(submitPrintOrder(oversized, approval, actor)).rejects.toMatchObject({
      code: 'shipping_details_required',
    });
    expect(mockQuote).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('requires the current sent, clear, QA-passed proof and exact price', async () => {
    const actor = 'operator@example.test';
    const candidates = [
      order({ proofSentAt: null as unknown as Date }),
      order({ holdReason: 'review guest address' as unknown as null }),
      order({ proof: { ...proof, qaPassed: false } }),
    ];
    for (const candidate of candidates) {
      await expect(submitPrintOrder(candidate, approval, actor)).rejects.toMatchObject({
        code: 'print_not_approved',
      });
    }
    await expect(
      submitPrintOrder(order(), { ...approval, confirmedTotalEur: 29 }, actor),
    ).rejects.toMatchObject({ code: 'print_not_approved' });
    expect(mockQuote).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('identifies a one-copy A5 staff proof without a premium revision', async () => {
    const staff = order({ copies: 1 });
    staff.request.printingOptions = {
      adminPrintOrder: true,
      orderKind: 'staff_proof',
      bookFormat: 'standard_a5',
    };
    await expect(printOrderView(staff)).resolves.toMatchObject({
      orderOrigin: 'staff_proof',
      proofOnly: true,
      purchaserEmail: null,
    });
  });

  it('checks A5 shipping after initial pagination and stops before sizing the cover', async () => {
    const pending = order();
    Object.assign(pending.fulfillment, {
      ticketId: id,
      status: 'pending',
      proof: null,
      quote: null,
      proofSentAt: null,
    });
    mockCurrentOrder = pending;
    mockRender.mockResolvedValueOnce(proof);
    mockQuote.mockRejectedValueOnce(new LuluAddressReviewError({ street1: 'Example 11' }));
    const result = await processPrintProof(id);
    expect(mockRender).toHaveBeenCalledTimes(1);
    expect(mockQuote).toHaveBeenCalledWith(expect.objectContaining({ pageCount: proof.pageCount }));
    expect(mockDimensions).not.toHaveBeenCalled();
    expect(result.fulfillment).toMatchObject({ status: 'held', proofSentAt: null, quote: null });
  });

  it('pins the A5 interior and validates a cover sized to the supplier-normalized page count', async () => {
    const pending = order();
    Object.assign(pending.fulfillment, {
      ticketId: id,
      status: 'pending',
      proof: null,
      quote: null,
      proofSentAt: null,
    });
    mockCurrentOrder = pending;
    const dimensions = { width: 868, height: 613 };
    const source = { ...proof, pageCount: 47 };
    mockRender.mockResolvedValue(source);
    mockDimensions.mockResolvedValue(dimensions);
    mockValidateDetailed
      .mockImplementationOnce(async (_kind, _options, _existing, remember) => {
        await remember('expired-interior');
        throw new Error('LULU_VALIDATION_PENDING');
      })
      .mockRejectedValueOnce(new LuluHttpError(404))
      .mockResolvedValueOnce({
        id: 'accepted-interior',
        sourcePageCount: 47,
        normalizedPageCount: 48,
        addedBlankPages: 1,
      });
    mockValidate
      .mockImplementationOnce(async (_kind, _options, _existing, remember) => {
        await remember('cover');
        throw new Error('LULU_VALIDATION_PENDING');
      })
      .mockResolvedValueOnce('cover');
    const send = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(Response.json({ success: true, data: { deliveryStatus: 'sent' } }));

    for (let attempt = 0; attempt < 3; attempt++) {
      const waiting = await processPrintProof(id);
      expect(waiting.fulfillment).toMatchObject({
        status: 'pending',
        proofSentAt: null,
        quote: null,
      });
      await expect(printOrderView(waiting)).resolves.toMatchObject({ proof: null });
    }
    expect(send).not.toHaveBeenCalled();
    expect(mockDimensions).toHaveBeenCalledTimes(1);
    expect(mockDimensions).toHaveBeenCalledWith({
      pageCount: 48,
      podPackageId: LULU_SKUS.paperback,
    });
    expect(mockRender).toHaveBeenCalledTimes(2);
    expect(mockRender).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: 'lulu', binding: 'paperback' }),
      dimensions,
      48,
    );

    const ready = await processPrintProof(id);
    expect(ready.fulfillment).toMatchObject({
      status: 'proof_ready',
      proofSentAt: expect.any(Date),
      lastError: null,
      proof: {
        interior: source.interior,
        pageCount: 47,
        normalizedPageCount: 48,
        addedBlankPages: 1,
        a5LuluValidated: true,
      },
      quote: { normalizedPageCount: 48 },
    });
    expect(mockValidateDetailed.mock.calls.map(([, , savedId]) => savedId)).toEqual([
      undefined,
      'expired-interior',
      undefined,
    ]);
    expect(
      mockValidate.mock.calls.map(([, options, savedId]) => [options.pageCount, savedId]),
    ).toEqual([
      [48, undefined],
      [48, 'cover'],
    ]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({
      printRequestId: id,
      proofVersion: 1,
      purchaserOrderPageAvailable: true,
      interiorGeneration: source.interior.generation,
      interiorSha256: source.interior.sha256,
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('requires a new version for a legacy A5 proof sized before Lulu added a blank', async () => {
    const legacy = order({
      proof: { ...fulfillment.proof, pageCount: 47, sourcePageCount: 47, addedBlankPages: 1 },
      quote: { ...fulfillment.quote, normalizedPageCount: 48 },
    });
    await expect(printOrderView(legacy)).resolves.toMatchObject({
      proof: { supplierValidated: false },
    });
    await expect(submitPrintOrder(legacy, approval, 'operator@example.test')).rejects.toMatchObject(
      {
        code: 'print_not_approved',
      },
    );
    await expect(queuePrintPreparation(legacy)).resolves.toMatchObject({
      fulfillment: {
        status: 'pending',
        proofVersion: 2,
        proof: null,
        quote: null,
        proofSentAt: null,
      },
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('coalesces a repeated queue request and does not render when another worker owns the lease', async () => {
    const stale = order({ status: 'manual_review' });
    mockCurrentOrder = order({ status: 'pending' });
    mockWriteWhere.mockReturnValueOnce(false);
    await expect(queuePrintPreparation(stale)).resolves.toMatchObject({
      fulfillment: { status: 'pending', proofVersion: 1 },
    });

    mockCurrentOrder.fulfillment.status = 'preparing';
    mockWriteWhere.mockImplementationOnce((condition) => {
      const { sql } = new PgDialect().sqlToQuery(condition);
      expect(sql).toContain('"ticket_id" is not null');
      expect(sql).toContain('"hold_reason" is null');
      expect(sql).toContain('"lease_until" <=');
      return false;
    });
    await expect(processPrintProof(id)).resolves.toMatchObject({
      fulfillment: { status: 'preparing', proofVersion: 1 },
    });
    expect(mockRender).not.toHaveBeenCalled();
  });

  it('holds a square order with the proposed fields before rendering or emailing', async () => {
    process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
    const pending = squareOrder();
    mockCurrentOrder = pending;
    Object.assign(pending.fulfillment, {
      status: 'pending',
      ticketId: id,
      proof: null,
      quote: null,
      proofSentAt: null,
    });
    mockQuote.mockRejectedValueOnce(new LuluAddressReviewError({ postcode: '1000-012' }));
    const result = await processPrintProof(id);
    expect(result.fulfillment).toMatchObject({
      status: 'held',
      quote: null,
      proofSentAt: null,
      shippingSnapshot: {
        postcode: '1000-001',
        luluAddressReview: {
          proofVersion: 1,
          suggested: { postcode: '1000-012' },
        },
      },
    });
    expect(mockRender).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
    await expect(
      correctPrintShipping(result, shippingSnapshot, 'staff@example.test', 2),
    ).rejects.toMatchObject({ code: 'stale_print_correction' });
    const corrected = await correctPrintShipping(
      result,
      { ...shippingSnapshot, postcode: '1000-012' },
      'staff@example.test',
      1,
    );
    expect(corrected.fulfillment).toMatchObject({
      status: 'held',
      proofVersion: 2,
      shippingSnapshot: { postcode: '1000-012' },
    });
    expect(corrected.fulfillment.shippingSnapshot).not.toHaveProperty('luluAddressReview');
    await expect(setPrintHold(corrected, null)).resolves.toMatchObject({
      fulfillment: {
        status: 'pending',
        proofVersion: 2,
        holdReason: null,
        proof: null,
        quote: null,
      },
    });
  });

  it('preserves the suggested fields if the address changes at final release', async () => {
    mockQuote.mockRejectedValueOnce(new LuluAddressReviewError({ city: 'Porto' }));
    const result = await submitPrintOrder(order(), approval, 'staff@example.test');
    expect(result.fulfillment).toMatchObject({
      status: 'held',
      quote: null,
      shippingSnapshot: { city: 'Lisbon', luluAddressReview: { suggested: { city: 'Porto' } } },
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('refreshes a changed cost without creating a supplier job', async () => {
    const updated = { ...express, totalEur: 32 };
    mockQuote.mockResolvedValue({ cheapest: updated, options: [updated] });
    const result = await submitPrintOrder(order(), approval, 'operator@example.test');
    expect(result.fulfillment.quote).toMatchObject({ totalEur: 32, perCopyEur: 16 });
    expect(result.fulfillment.quote).not.toMatchObject({ confirmationId });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  describe('shipping service review', () => {
    const actor = 'operator@example.test';
    const ground = {
      shippingLevel: 'GROUND',
      totalEur: 20,
      shippingCostExclTaxEur: 3,
      estimatedArrival: { earliest: '2026-12-08', latest: '2026-12-11' },
    };
    const fastest = {
      ...express,
      estimatedArrival: { earliest: '2026-12-03', latest: '2026-12-05' },
    };
    const rates = { cheapest: ground, fastest, options: [ground, fastest] };

    function legacyOrder() {
      const legacy = order();
      legacy.fulfillment.quote = { ...fulfillment.quote, options: undefined };
      return legacy;
    }

    it('refreshes a legacy quote and defaults to the current cheapest tracked service', async () => {
      mockQuote.mockResolvedValue(rates);
      const result = await refreshPrintShipping(legacyOrder(), approval);
      expect(result.fulfillment.quote).toMatchObject({
        ...ground,
        perCopyEur: 10,
        cheapestShippingLevel: 'GROUND',
        fastestShippingLevel: 'EXPRESS',
        options: [
          { ...ground, perCopyEur: 10 },
          { ...fastest, perCopyEur: 15 },
        ],
      });
      expect(result.fulfillment.quote).not.toMatchObject({ confirmationId });
      const release = await submitPrintOrder(legacyOrder(), approval, actor);
      expect(release.fulfillment.quote).toMatchObject({ shippingLevel: 'GROUND' });
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it('requires a current shipping quote and persists the reviewed fast service', async () => {
      mockQuote.mockResolvedValue(rates);
      mockCurrentOrder = legacyOrder();
      const ready = await refreshPrintShipping(mockCurrentOrder, approval);
      const cheapest = ready.fulfillment.quote as PrintQuote;
      const selection = {
        confirmationId: cheapest.confirmationId,
        proofVersion: ready.fulfillment.proofVersion,
        shippingLevel: 'EXPRESS',
      };
      await expect(
        selectPrintShipping(ready, { ...selection, confirmationId }),
      ).rejects.toMatchObject({ code: 'stale_print_quote' });
      await expect(
        selectPrintShipping(ready, { ...selection, proofVersion: 2 }),
      ).rejects.toMatchObject({ code: 'stale_print_quote' });
      await expect(
        selectPrintShipping(ready, { ...selection, shippingLevel: 'MAIL' }),
      ).rejects.toMatchObject({ code: 'print_shipping_unavailable' });
      const selected = await selectPrintShipping(ready, selection);
      const quote = selected.fulfillment.quote as PrintQuote;
      expect(quote).toMatchObject({ ...fastest, perCopyEur: 15 });
      expect(quote.shippingCostExclTaxEur).toBeUndefined();
      expect(quote.confirmationId).not.toBe(cheapest.confirmationId);
      expect(selected.fulfillment.proofVersion).toBe(ready.fulfillment.proofVersion);
      expect(selected.fulfillment.creditsSpent).toBe(ready.fulfillment.creditsSpent);
      expect(mockSubmit).not.toHaveBeenCalled();

      const updatedApproval = { ...approval, confirmationId: quote.confirmationId };
      await expect(submitPrintOrder(selected, approval, actor)).rejects.toMatchObject({
        code: 'print_not_approved',
      });
      await expect(
        submitPrintOrder(selected, { ...updatedApproval, proofVersion: undefined }, actor),
      ).rejects.toMatchObject({
        code: 'print_not_approved',
      });
      mockSubmit.mockResolvedValueOnce({
        id: '99',
        status: 'CREATED',
        externalId: orderNumber,
        lines: [{ external_id: orderNumber + '-1' }],
      });
      const stillAvailable = { ...fastest, shippingLevel: 'EXPEDITED' };
      mockQuote.mockResolvedValue({
        ...rates,
        fastest: stillAvailable,
        options: [...rates.options, stillAvailable],
      });
      const released = await submitPrintOrder(selected, updatedApproval, actor);
      expect(released.fulfillment.status).toBe('submitted');
      expect(mockSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ shippingLevel: 'EXPRESS' }),
      );
      expect(mockSubmit).toHaveBeenCalledTimes(1);
    });

    it.each(['later', 'absent'] as const)(
      'seeks approval when selected service dates become %s',
      async (change) => {
        const ready = order({
          quote: { ...fulfillment.quote, ...fastest, options: [{ ...fastest, perCopyEur: 15 }] },
        });
        const updated =
          change === 'later'
            ? { ...fastest, estimatedArrival: { earliest: '2026-12-04', latest: '2026-12-06' } }
            : express;
        mockQuote.mockResolvedValue({ cheapest: updated, options: [updated] });
        const result = await submitPrintOrder(ready, approval, actor);
        expect(result.fulfillment.status).toBe('proof_ready');
        expect(result.fulfillment.quote).not.toMatchObject({ confirmationId });
        expect((result.fulfillment.quote as PrintQuote).estimatedArrival).toEqual(
          'estimatedArrival' in updated ? updated.estimatedArrival : undefined,
        );
        expect(mockSubmit).not.toHaveBeenCalled();
      },
    );

    it('returns the remaining tracked option for renewed approval if the selected service disappears', async () => {
      mockQuote.mockResolvedValue({ cheapest: ground, fastest: ground, options: [ground] });
      const result = await submitPrintOrder(order(), approval, actor);
      expect(result.fulfillment).toMatchObject({
        status: 'proof_ready',
        lastError: expect.stringContaining('unavailable'),
        quote: { ...ground, options: [{ ...ground, perCopyEur: 10 }] },
      });
      expect(result.fulfillment.quote).not.toMatchObject({ confirmationId });
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it('loses the release claim when another staff member changes shipping during the supplier quote', async () => {
      const ready = order({
        quote: {
          ...fulfillment.quote,
          ...ground,
          perCopyEur: 10,
          cheapestShippingLevel: ground.shippingLevel,
          fastestShippingLevel: fastest.shippingLevel,
          options: [
            { ...ground, perCopyEur: 10 },
            { ...fastest, perCopyEur: 15 },
          ],
        },
      });
      mockQuote.mockImplementationOnce(async () => {
        const selected = await selectPrintShipping(ready, {
          ...approval,
          shippingLevel: 'EXPRESS',
        });
        const selectedRevision = selected.fulfillment.updatedAt.toISOString();
        mockWriteWhere.mockImplementationOnce((condition) => {
          const { params } = new PgDialect().sqlToQuery(condition);
          expect(params).toContain(ready.fulfillment.updatedAt.toISOString());
          return params.includes(selectedRevision);
        });
        return rates;
      });

      await expect(
        submitPrintOrder(ready, { ...approval, confirmedTotalEur: 20 }, actor),
      ).rejects.toMatchObject({ code: 'stale_print_attempt' });
      expect(mockSubmit).not.toHaveBeenCalled();
    });

    it.each([25, 30])(
      'requires renewed approval when the selected service premium changes from a €%i baseline',
      async (totalEur) => {
        const oldCheapest = totalEur === 25 ? { ...ground, totalEur } : fastest;
        const ready = order({
          quote: {
            ...fulfillment.quote,
            ...fastest,
            cheapestShippingLevel: oldCheapest.shippingLevel,
            options: [
              { ...oldCheapest, perCopyEur: oldCheapest.totalEur / 2 },
              ...(oldCheapest === fastest ? [] : [{ ...fastest, perCopyEur: 15 }]),
            ],
          },
        });
        mockQuote.mockResolvedValue(rates);
        const result = await submitPrintOrder(ready, approval, actor);
        expect(result.fulfillment.status).toBe('proof_ready');
        expect(result.fulfillment.quote).toMatchObject({
          ...fastest,
          cheapestShippingLevel: 'GROUND',
        });
        expect(result.fulfillment.quote).not.toMatchObject({ confirmationId });
        expect(mockSubmit).not.toHaveBeenCalled();
      },
    );
  });

  it('applies the EUR ceiling to landed total divided by copies', async () => {
    mockCeiling = '14.99';
    await expect(
      submitPrintOrder(order(), approval, 'operator@example.test'),
    ).rejects.toMatchObject({ code: 'lulu_ceiling_exceeded' });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('allows review after an explicit supplier validation rejection', async () => {
    mockSubmit.mockRejectedValue(new LuluHttpError(400));
    const result = await submitPrintOrder(order(), approval, 'operator@example.test');
    expect(result.fulfillment).toMatchObject({ status: 'manual_review', quote: null });
  });

  it('blocks Lulu release for an existing duplicate order number', async () => {
    mockOrderNumberLookup.mockResolvedValueOnce([{ conflictingPrintRequestId: 'other-request' }]);
    await expect(
      submitPrintOrder(order(), approval, 'operator@example.test'),
    ).rejects.toMatchObject({ code: 'print_order_number_conflict' });
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('reconciles an ambiguous create without ever resubmitting it', async () => {
    mockSubmit.mockRejectedValue(new Error('lost supplier response'));
    mockFind.mockResolvedValue(null);
    const actor = 'operator@example.test';
    mockCurrentOrder = order();
    const uncertain = await submitPrintOrder(mockCurrentOrder, approval, actor);
    expect(uncertain.fulfillment.status).toBe('uncertain');
    expect(mockWrite.mock.calls.map(([values]) => values.status)).toEqual([
      'submitting',
      'uncertain',
    ]);
    await submitPrintOrder(uncertain, approval, actor);
    expect((await reconcilePrintOrder(uncertain)).fulfillment.status).toBe('uncertain');
    expect(mockWrite.mock.calls[0][0]).toMatchObject({ luluExternalId: orderNumber });
    expect(mockFind).toHaveBeenCalledWith(orderNumber);
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });

  it('updates the Admin ticket when reconciliation first confirms a production Lulu submission', async () => {
    process.env.LULU_PRINT_ENVIRONMENT = 'production';
    const fetchTicket = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(null));
    const vendor = {
      id: '77',
      status: 'IN_PRODUCTION',
      externalId: orderNumber,
      tracking: [],
      lines: [{ external_id: orderNumber + '-1' }],
    };
    mockCurrentOrder = order({ status: 'uncertain', luluExternalId: orderNumber });
    mockCurrentOrder.fulfillment.ticketId = confirmationId;
    mockFind.mockResolvedValue(vendor);
    mockGetJob.mockResolvedValue(vendor);

    const recorded = await reconcilePrintOrder(mockCurrentOrder);
    expect(recorded.fulfillment).toMatchObject({ status: 'submitted', vendor });
    const [url, init] = fetchTicket.mock.calls[0];
    expect(String(url)).toBe('https://admin.test/api/tickets/print-dispatched');
    expect(init).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
    expect(JSON.parse(String(init?.body))).toEqual({
      ticketId: confirmationId,
      printRequestId: id,
    });

    await reconcilePrintOrder(recorded);
    expect(fetchTicket).toHaveBeenCalledTimes(1);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it.each([
    ['sandbox', 'CREATED'],
    ['production', 'ERROR'],
    ['production', 'CANCELED'],
    ['production', 'PAYMENT_FAILED'],
  ])('does not update the ticket when Lulu in %s reports %s', async (environment, status) => {
    process.env.LULU_PRINT_ENVIRONMENT = environment;
    const fetchTicket = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(null));
    mockCurrentOrder = order({ status: 'uncertain', luluExternalId: orderNumber });
    mockCurrentOrder.fulfillment.ticketId = confirmationId;
    mockFind.mockResolvedValue({
      id: '77',
      status,
      externalId: orderNumber,
      tracking: [],
      lines: [{ external_id: orderNumber + '-1' }],
    });

    await expect(reconcilePrintOrder(mockCurrentOrder)).resolves.toMatchObject({
      fulfillment: { status: 'submitted', vendor: { id: '77', status } },
    });
    expect(fetchTicket).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it.each([null, orderNumber])(
    'reconciles signed callback references with stored ID %s',
    async (storedId) => {
      process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
      const externalId = storedId ?? id;
      mockCurrentOrder = order({ status: 'uncertain', luluExternalId: storedId });
      mockFind.mockResolvedValue({
        id: '77',
        status: 'CREATED',
        externalId,
        tracking: [],
        lines: [{ external_id: externalId + '-1' }],
      });

      await reconcileLuluWebhook('77', externalId);

      expect(mockFind).toHaveBeenCalledWith(externalId);
      expect(mockCurrentOrder.fulfillment).toMatchObject({ status: 'submitted' });
    },
  );

  it('cancels a cancelable submitted Lulu job and rejects canceling in-production jobs', async () => {
    process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
    const submitted = order({
      status: 'submitted',
      vendor: {
        id: '77',
        status: 'UNPAID',
        externalId: id,
        tracking: [],
        lines: [{ external_id: id + '-1', tracking_urls: [] }],
      } as never,
    });
    mockCurrentOrder = submitted;
    mockCancel.mockResolvedValue({ name: 'CANCELED', line_item_statuses: [] });
    mockGetJob.mockResolvedValue({
      id: '77',
      status: 'CANCELED',
      externalId: id,
      tracking: [],
      lines: [{ external_id: id + '-1', tracking_urls: [] }],
    });
    const canceled = await cancelSubmittedLuluOrder(
      submitted,
      'Admin canceled due to address typo',
      'operator@example.test',
    );
    expect(mockCancel).toHaveBeenCalledWith('77');
    expect(canceled.fulfillment.vendor).toMatchObject({ id: '77', status: 'CANCELED' });

    const inProduction = order({
      status: 'submitted',
      vendor: {
        id: '78',
        status: 'IN_PRODUCTION',
        externalId: id,
        tracking: [],
        lines: [{ external_id: id + '-1', tracking_urls: [] }],
      } as never,
    });
    await expect(
      cancelSubmittedLuluOrder(inProduction, 'Too late', 'operator@example.test'),
    ).rejects.toMatchObject({ code: 'lulu_cancel_unavailable' });
  });

  it('prepares and submits multi-copy adminPrintOrder orders without sending customer proof email', async () => {
    process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
    const adminOrder = order({
      status: 'held',
      ticketId: id,
      holdReason: null as never,
      proof: null as never,
      quote: null as never,
      proofSentAt: null as never,
      copies: 2,
    } as never);
    adminOrder.request.printingOptions = { adminPrintOrder: true, orderKind: 'admin_order' };
    mockCurrentOrder = adminOrder;
    mockRender.mockResolvedValue(proof);
    mockDimensions.mockResolvedValue({ width: 1000, height: 650 });
    mockValidate.mockResolvedValue('val-1');
    const fetchSpy = jest.spyOn(global, 'fetch');

    const prepared = await preparePrintOrderNow(adminOrder);
    expect(prepared.fulfillment.status).toBe('proof_ready');
    expect(prepared.fulfillment.proofSentAt).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    mockCurrentOrder = prepared;
    const readyQuote = prepared.fulfillment.quote as { confirmationId: string; totalEur: number };
    mockSubmit.mockResolvedValue({
      id: '99',
      status: 'CREATED',
      externalId: orderNumber,
      tracking: [],
      lines: [{ external_id: orderNumber + '-1', tracking_urls: [] }],
    });
    mockGetJobCosts.mockResolvedValue({
      currency: 'EUR',
      total: 30,
      amountExclTax: '25.00',
      fees: [],
    });
    const dispatched = await submitPrintOrder(
      prepared,
      {
        ...approval,
        confirmationId: readyQuote.confirmationId,
        confirmedTotalEur: readyQuote.totalEur,
      },
      'operator@example.test',
    );
    expect(dispatched.fulfillment.status).toBe('submitted');
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({ copies: 2 }));
  });

  it('exposes unpaid/cancelable flags on Lulu vendor views without breaking manual_dispatching vendor objects', async () => {
    const unpaidLulu = order({
      provider: 'lulu',
      status: 'submitted',
      vendor: {
        id: '77',
        status: 'UNPAID',
        externalId: id,
        tracking: [],
        lines: [{ external_id: id + '-1', tracking_urls: [] }],
      } as never,
    });
    await expect(printOrderView(unpaidLulu)).resolves.toMatchObject({
      vendor: { id: '77', status: 'UNPAID', unpaid: true, cancelable: true },
    });

    const manualDispatching = order({
      provider: 'manual',
      status: 'manual_dispatching',
      vendor: { reservationId: 'r1', partnerId: 'p1' } as never,
    });
    await expect(printOrderView(manualDispatching)).resolves.toMatchObject({
      vendor: { reservationId: 'r1', partnerId: 'p1' },
    });
  });
});

describe('Versioned purchaser proof review', () => {
  const sentAt = new Date('2026-11-21T13:00:00Z');
  const deadline = new Date('2026-11-22T13:00:00Z');
  const customer = { printRequestId: id, authorId: id, proofVersion: 1 };
  const manualApproval = {
    partnerId: id,
    recipient: 'print@example.test',
    previewId: 'a'.repeat(64),
    proofVersion: 1,
    checkedInbox: true,
  };
  const urgentReason = 'The customer has a fixed delivery deadline.';
  const urgentApproval = { ...manualApproval, urgentReason: '  ' + urgentReason + '  ' };
  const operator = 'staff@example.test';

  function paidWithReview() {
    const paid = order({ creditsSpent: 10, proofSentAt: sentAt });
    paid.request.authorId = id;
    paid.request.status = 'requested';
    paid.request.requestedAt = new Date('2026-11-21T12:00:00Z');
    paid.request.printingOptions = {
      receiptPolicy: { provider: 'lulu', automaticFulfillment: true, proofReviewHours: 24 },
    };
    paid.fulfillment.authorId = id;
    paid.fulfillment.ticketId = id;
    paid.fulfillment.nextAutomaticReleaseAt = deadline;
    paid.fulfillment.proofReviewIssues = {};
    paid.fulfillment.proofReviews = {
      1: {
        sentAt: sentAt.toISOString(),
        deadline: deadline.toISOString(),
        durationHours: 24,
        automaticLuluRelease: true,
        proofIdentity: proofReviewIdentity(paid.fulfillment, proof),
      },
    };
    return paid;
  }

  function withManualProvider(paid: ReturnType<typeof paidWithReview>) {
    paid.fulfillment.provider = 'manual';
    const reviews = paid.fulfillment.proofReviews as { 1: Record<string, unknown> };
    reviews[1].proofIdentity = proofReviewIdentity(paid.fulfillment, proof);
    return paid;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-11-22T12:59:00Z'));
    mockWriteWhere.mockReset();
    mockHasPurchaserPrintPayment.mockReset().mockResolvedValue(true);
    mockPurchaserDelivery.mockReset();
    mockAutomatic = true;
    mockCeiling = '20';
    mockProofReviewHours = 24;
    mockCurrentOrder = paidWithReview();
    mockOrderNumberLookup.mockResolvedValue([]);
    mockQuote.mockResolvedValue({ cheapest: express, options: [express] });
    mockSubmit.mockReset();
    jest.replaceProperty(process, 'env', {
      ...process.env,
      LULU_PAPERBACK_POD_PACKAGE_ID: LULU_SKUS.paperback,
      LULU_PRINT_ENVIRONMENT: 'sandbox',
    });
  });

  afterEach(() => {
    mockAutomatic = false;
    mockProvider = 'lulu';
    mockProofReviewHours = 24;
    mockReleaseCandidates = undefined;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('starts the frozen window at the supplier-independent confirmed mail time', async () => {
    const paid = mockCurrentOrder!;
    paid.fulfillment = {
      ...paid.fulfillment,
      proofSentAt: null,
      proofReviews: {},
      nextAutomaticReleaseAt: null,
      status: 'pending',
    };
    mockProofReviewHours = 12;
    const send = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json({}, { status: 202 }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          data: { deliveryStatus: 'sent', sentAt: sentAt.toISOString() },
        }),
      );
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(processPrintProof(id)).resolves.toMatchObject({
        fulfillment: { status: 'pending', proofSentAt: null, nextAutomaticReleaseAt: null },
      });
      mockProofReviewHours = 36;
    }
    await expect(processPrintProof(id)).resolves.toMatchObject({
      fulfillment: {
        status: 'proof_ready',
        proofSentAt: sentAt,
        nextAutomaticReleaseAt: new Date('2026-11-22T01:00:00Z'),
        proofReviews: { 1: { durationHours: 12, sentAt: sentAt.toISOString() } },
      },
    });
    expect(JSON.parse(String(send.mock.calls[2]?.[1]?.body))).toMatchObject({
      purchaserReview: { windowHours: 12, automaticFulfillment: true },
    });
  });

  it('blocks a paid release until exactly 24 elapsed hours and still requires the live switch', async () => {
    const paid = mockCurrentOrder!;
    expect(getPrintProofReview(paid.fulfillment).status).toBe('awaiting_response');
    await expect(submitPrintOrder(paid, approval, 'staff@example.test')).rejects.toMatchObject({
      code: 'proof_review_pending',
    });
    jest.setSystemTime(deadline);
    expect(getPrintProofReview(paid.fulfillment).status).toBe('window_ended');
    mockAutomatic = false;
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: { status: 'proof_ready' },
    });
    expect(mockSubmit).not.toHaveBeenCalled();
    mockAutomatic = true;
    mockProvider = 'none';
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: { status: 'proof_ready', nextAutomaticReleaseAt: deadline },
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('retains the checkout plan when proof delivery happens during a temporary pause', async () => {
    const paid = mockCurrentOrder!;
    paid.fulfillment = {
      ...paid.fulfillment,
      proofSentAt: null,
      proofReviews: {},
      nextAutomaticReleaseAt: null,
      status: 'pending',
    };
    mockAutomatic = false;
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      Response.json({
        success: true,
        data: { deliveryStatus: 'sent', sentAt: sentAt.toISOString() },
      }),
    );
    await expect(processPrintProof(id)).resolves.toMatchObject({
      fulfillment: {
        status: 'proof_ready',
        nextAutomaticReleaseAt: deadline,
        proofReviews: { 1: { automaticLuluRelease: true } },
      },
    });
  });

  it('keeps historically staff-released purchases out of the automatic path', async () => {
    jest.setSystemTime(deadline);
    const paid = mockCurrentOrder!;
    paid.request.printingOptions = {
      receiptPolicy: { provider: 'lulu', automaticFulfillment: false, proofReviewHours: 24 },
    };
    await expect(submitPrintOrder(paid, approval, 'system', true)).rejects.toMatchObject({
      code: 'automatic_print_unavailable',
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it.each([
    ['hard_bounce', true],
    ['soft_bounce', false],
  ] as const)('holds Lulu timeout release on a matching %s', async (status, automatic) => {
    jest.setSystemTime(deadline);
    const paid = mockCurrentOrder!;
    mockPurchaserDelivery.mockImplementationOnce((condition, lock) => {
      expect(new PgDialect().sqlToQuery(condition).params).toEqual([id]);
      expect(lock).toBe('share');
      return [{ email: 'OWNER@example.test', status }];
    });
    await expect(
      submitPrintOrder(paid, approval, 'staff@example.test', automatic),
    ).resolves.toMatchObject({
      fulfillment: {
        status: 'held',
        holdReason: expect.stringContaining('recorded bounce'),
        nextAutomaticReleaseAt: null,
        luluExternalId: null,
      },
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it.each([
    { email: 'changed@example.test', status: 'hard_bounce' },
    { email: shippingSnapshot.email, status: 'soft_bounce' },
    { email: emailVariables.email, status: 'unsub' },
  ])('does not use $status for $email to hold a paid timeout release', async (delivery) => {
    jest.setSystemTime(deadline);
    const paid = mockCurrentOrder!;
    mockPurchaserDelivery.mockReturnValueOnce([delivery]);
    mockSubmit.mockRejectedValueOnce(new Error('connection lost'));
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: { status: 'uncertain', luluExternalId: orderNumber },
    });
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });

  it('reserves an urgent manual send during the active review and records the operator and reason', async () => {
    const paid = withManualProvider(mockCurrentOrder!);
    await expect(reserveManualPrint(paid, manualApproval, operator)).rejects.toMatchObject({
      code: 'proof_review_pending',
    });
    const proofReviews = paid.fulfillment.proofReviews;
    const result = await reserveManualPrint(paid, urgentApproval, operator);
    expect(mockWrite).toHaveBeenCalledTimes(1);
    expect(paid.fulfillment).toMatchObject({
      status: 'manual_dispatching',
      approvedBy: operator,
      approvedAt: new Date(),
      proofReviews,
      vendor: {
        reservationId: result.reservationId,
        automatic: false,
        actor: operator,
        proofVersion: 1,
        urgentReason,
        reservedAt: new Date().toISOString(),
      },
    });
    expect(getPrintProofReview(paid.fulfillment).status).toBe('awaiting_response');
    expect(mockEnsureAvailable).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['automated', { automatic: true }, 'urgent_print_unavailable'],
    ['no inbox check', { checkedInbox: false }, 'manual_print_not_ready'],
    ['wrong proof version', { proofVersion: 2 }, 'manual_print_not_ready'],
    ['whitespace reason', { urgentReason: '  ' }, 'urgent_print_unavailable'],
  ] as const)('rejects urgent local send with %s', async (_label, input, code) => {
    const paid = withManualProvider(mockCurrentOrder!);
    await expect(
      reserveManualPrint(paid, { ...urgentApproval, ...input }, operator),
    ).rejects.toMatchObject({ code });
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('requires payment, a matching delivery record, no hold, and no open issue or objection', async () => {
    const paid = withManualProvider(mockCurrentOrder!);
    mockHasPurchaserPrintPayment.mockResolvedValueOnce(false);
    const dispatch = () => reserveManualPrint(paid, urgentApproval, operator);
    await expect(dispatch()).rejects.toMatchObject({ code: 'print_not_paid' });
    paid.fulfillment.proofSentAt = new Date(sentAt.getTime() + 1);
    await expect(dispatch()).rejects.toMatchObject({ code: 'proof_review_unavailable' });
    paid.fulfillment.proofSentAt = sentAt;
    paid.fulfillment.holdReason = 'Address correction';
    await expect(dispatch()).rejects.toMatchObject({ code: 'manual_print_not_ready' });
    paid.fulfillment.holdReason = null;
    paid.fulfillment.proofReviewIssues = {
      issue: {
        proofVersion: 1,
        reason: 'Correct the address',
        reportedAt: sentAt.toISOString(),
        urgency: 'hold',
      },
    };
    await expect(dispatch()).rejects.toMatchObject({ code: 'proof_review_unavailable' });
    paid.fulfillment.proofReviewIssues = {};
    const reviews = paid.fulfillment.proofReviews as { 1: Record<string, unknown> };
    reviews[1].objectedAt = sentAt.toISOString();
    await expect(dispatch()).rejects.toMatchObject({ code: 'proof_review_pending' });
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('requires the current review window to be active for urgent local dispatch', async () => {
    jest.setSystemTime(deadline);
    const paid = withManualProvider(mockCurrentOrder!);
    await expect(reserveManualPrint(paid, urgentApproval, operator)).rejects.toMatchObject({
      code: 'urgent_print_unavailable',
    });
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'holds a manual printer reservation if the proof bounced (urgent: %s)',
    async (urgent) => {
      if (!urgent) jest.setSystemTime(deadline);
      const paid = withManualProvider(mockCurrentOrder!);
      mockPurchaserDelivery.mockReturnValueOnce([
        { email: emailVariables.email, status: 'hard_bounce' },
      ]);
      await expect(
        reserveManualPrint(paid, urgent ? urgentApproval : manualApproval, operator),
      ).rejects.toMatchObject({ code: 'print_proof_email_bounced' });
      expect(paid.fulfillment).toMatchObject({
        status: 'held',
        holdReason: expect.stringContaining('recorded bounce'),
        vendor: null,
      });
    },
  );

  it('accepts signed-in approval evidence without waiting on the recorded bounce', async () => {
    const paid = mockCurrentOrder!;
    mockPurchaserDelivery.mockReturnValueOnce([
      { email: emailVariables.email, status: 'hard_bounce' },
    ]);
    await recordPurchaserPrintProofDecision({ ...customer, decision: 'approve' });
    mockSubmit.mockRejectedValueOnce(new Error('connection lost'));
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: { status: 'uncertain', luluExternalId: orderNumber },
    });
    expect(mockPurchaserDelivery).not.toHaveBeenCalled();
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });

  it('sends an exhausted definite mail failure to staff and requeues only as a fresh version', async () => {
    const paid = mockCurrentOrder!;
    paid.fulfillment = {
      ...paid.fulfillment,
      proofSentAt: null,
      proofReviews: {},
      nextAutomaticReleaseAt: null,
      status: 'pending',
    };
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      Response.json(
        {
          data: { deliveryStatus: 'failed', retryExhausted: true },
        },
        { status: 503 },
      ),
    );
    await expect(processPrintProof(id)).resolves.toMatchObject({
      fulfillment: {
        status: 'manual_review',
        proofSentAt: null,
        nextAutomaticReleaseAt: null,
        lastError: expect.stringContaining('failed repeatedly'),
        emailVariables: { proofEmailExhausted: true },
      },
    });
    await expect(queuePrintPreparation(paid)).resolves.toMatchObject({
      fulfillment: { status: 'pending', proofVersion: 2, nextAutomaticReleaseAt: null },
    });
  });

  it('stops automatic release for a purchaser objection received before a delayed email confirmation', async () => {
    const paid = mockCurrentOrder!;
    paid.fulfillment = {
      ...paid.fulfillment,
      status: 'preparing',
      proofSentAt: null,
      leaseId: id,
      proofReviews: {},
      nextAutomaticReleaseAt: null,
      emailVariables: {
        ...emailVariables,
        proofEmailAttempted: true,
        proofReviewPlan: {
          proofVersion: 1,
          windowHours: 24,
          automaticFulfillment: true,
          attemptedAt: sentAt.toISOString(),
        },
      },
    };
    const reply = {
      proofVersion: 1,
      senderEmail: emailVariables.email,
      messageId: 'reply-before-delivery-confirmation',
      receivedAt: '2026-11-21T13:05:00Z',
      disposition: 'objection' as const,
    };
    await expect(recordPrintProofReply(paid, reply)).resolves.toMatchObject({
      outcome: 'hold_applied',
    });
    expect(paid.fulfillment).toMatchObject({
      status: 'held',
      leaseId: null,
      nextAutomaticReleaseAt: null,
    });
    await expect(setPrintHold(paid, null)).rejects.toMatchObject({
      code: 'disputed_proof_requires_revision',
    });
    await expect(recordPrintProofReply(paid, reply)).resolves.toMatchObject({
      outcome: 'hold_applied',
      duplicate: true,
    });
  });

  it('advances the automatic release date after a signed-in approval and never retries an uncertain create', async () => {
    const paid = mockCurrentOrder!;
    await expect(
      recordPurchaserPrintProofDecision({ ...customer, decision: 'approve' }),
    ).resolves.toEqual({
      status: 'approved',
    });
    expect(paid.fulfillment.nextAutomaticReleaseAt).toEqual(new Date());
    mockSubmit.mockRejectedValueOnce(new Error('connection lost'));
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: {
        status: 'uncertain',
        nextAutomaticReleaseAt: null,
        luluExternalId: orderNumber,
      },
    });
    await submitPrintOrder(paid, approval, 'system', true);
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    mockFind.mockResolvedValueOnce({
      id: '77',
      status: 'UNPAID',
      externalId: orderNumber,
      tracking: [],
      lines: [{ external_id: orderNumber + '-1', tracking_urls: [] }],
    });
    await expect(reconcilePrintOrder(paid)).resolves.toMatchObject({
      fulfillment: { status: 'submitted', vendor: { id: '77', status: 'UNPAID' } },
    });
    expect(mockFind).toHaveBeenCalledWith(orderNumber);
  });

  it('requires a new version after a disputed proof and records old replies for staff', async () => {
    jest.setSystemTime(deadline);
    const paid = mockCurrentOrder!;
    const objection = { ...customer, decision: 'object' as const, reason: 'Wrong cover' };
    await expect(recordPurchaserPrintProofDecision(objection)).resolves.toEqual({ status: 'held' });
    expect(paid.fulfillment).toMatchObject({ status: 'held', nextAutomaticReleaseAt: null });
    expect(getPrintProofReview(paid.fulfillment).status).toBe('objection');
    await expect(submitPrintOrder(paid, approval, 'system', true)).rejects.toMatchObject({
      code: 'print_not_approved',
    });
    expect(mockSubmit).not.toHaveBeenCalled();
    await expect(setPrintHold(paid, null)).rejects.toMatchObject({
      code: 'disputed_proof_requires_revision',
    });
    await revisePrintProof(paid);
    await expect(setPrintHold(paid, null)).resolves.toMatchObject({
      fulfillment: { proofVersion: 2, status: 'pending' },
    });
    await expect(
      recordPurchaserPrintProofDecision({ ...customer, decision: 'approve' }),
    ).resolves.toEqual({ status: 'stale_version' });
    await expect(
      recordPurchaserPrintProofDecision({ ...objection, reason: 'Supplemental detail' }),
    ).resolves.toEqual({ status: 'stale_version' });
  });

  it('records an urgent report if reservation won the optimistic update race', async () => {
    const paid = mockCurrentOrder!;
    mockWriteWhere.mockImplementationOnce(() => {
      paid.fulfillment = { ...paid.fulfillment, status: 'submitting', luluExternalId: orderNumber };
      return false;
    });
    await expect(
      recordPurchaserPrintProofDecision({
        ...customer,
        decision: 'object',
        reason: 'Wrong author',
      }),
    ).resolves.toEqual({ status: 'urgent_review' });
    expect(paid.fulfillment.status).toBe('submitting');
    expect(mockWrite.mock.lastCall?.[0]).toEqual({ proofReviewIssues: expect.anything() });
  });

  it.each(['EXPRESS', 'GROUND'])('uses fresh tracked service %s within the cap', async (level) => {
    jest.setSystemTime(deadline);
    const paid = mockCurrentOrder!;
    const changed = {
      shippingLevel: level,
      totalEur: 31,
      estimatedArrival: { earliest: '2026-11-25', latest: '2026-11-29' },
    };
    mockQuote.mockResolvedValueOnce({ cheapest: changed, options: [changed] });
    mockSubmit.mockResolvedValueOnce({
      id: '77',
      status: 'PRODUCTION_READY',
      externalId: orderNumber,
      tracking: [],
      lines: [{ external_id: orderNumber + '-1', tracking_urls: [] }],
    });
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: { status: 'submitted', quote: changed, creditsSpent: 10 },
    });
    expect(mockSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        shippingLevel: level,
        shippingAddress: shippingSnapshot,
        copies: 2,
      }),
    );
  });

  function paidGroundOrder() {
    const paid = mockCurrentOrder!;
    paid.fulfillment.proof = { ...fulfillment.proof, a5LuluValidated: true };
    paid.request.printingOptions = {
      ...(paid.request.printingOptions as Record<string, unknown>),
      deliveryPriority: 'faster',
      fasterDeliveryCredits: 9,
    };
    const mail = { shippingLevel: 'MAIL', totalEur: 20, perCopyEur: 10 };
    const ground = { shippingLevel: 'GROUND', totalEur: 30, perCopyEur: 15 };
    paid.fulfillment.quote = {
      ...fulfillment.quote,
      ...ground,
      cheapestShippingLevel: 'MAIL',
      options: [mail, ground],
    };
    return { paid, mail, ground };
  }

  it('selects Ground for the final proof and emails the original surcharge once per order', async () => {
    const { paid, mail, ground } = paidGroundOrder();
    paid.fulfillment = {
      ...paid.fulfillment,
      status: 'pending',
      quote: null,
      proofSentAt: null,
      proofReviews: {},
      nextAutomaticReleaseAt: null,
    };
    mockQuote.mockResolvedValueOnce({
      cheapest: mail,
      fastest: express,
      options: [mail, ground, express],
    });
    const send = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      Response.json({
        success: true,
        data: { deliveryStatus: 'sent', sentAt: sentAt.toISOString() },
      }),
    );
    await expect(processPrintProof(id)).resolves.toMatchObject({
      fulfillment: {
        status: 'proof_ready',
        quote: { shippingLevel: 'GROUND' },
        nextAutomaticReleaseAt: deadline,
      },
    });
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({
      deliveryPriority: 'faster',
      fasterDeliveryCredits: 9,
    });
  });

  it('keeps a Faster paperback on hold when Lulu has no tracked service at preparation', async () => {
    const { paid } = paidGroundOrder();
    paid.fulfillment = { ...paid.fulfillment, status: 'pending', quote: null, proofSentAt: null };
    mockQuote.mockRejectedValueOnce(new Error('LULU_NO_TRACKED_SHIPPING'));
    await expect(processPrintProof(id)).resolves.toMatchObject({
      fulfillment: { status: 'held', provider: 'lulu', nextAutomaticReleaseAt: null },
    });
  });

  it('automatically releases the paid Ground service even when it is neither cheapest nor fastest', async () => {
    jest.setSystemTime(deadline);
    const { paid, mail, ground } = paidGroundOrder();
    const updated = { ...ground, totalEur: 31 };
    mockQuote.mockResolvedValueOnce({
      cheapest: mail,
      fastest: express,
      options: [mail, updated, express],
    });
    mockSubmit.mockResolvedValueOnce({
      id: '77',
      status: 'PRODUCTION_READY',
      externalId: orderNumber,
      tracking: [],
      lines: [{ external_id: orderNumber + '-1', tracking_urls: [] }],
    });
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: {
        status: 'submitted',
        quote: { shippingLevel: 'GROUND', totalEur: 31 },
        creditsSpent: 10,
      },
    });
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({ shippingLevel: 'GROUND' }));
  });

  it('prevents a paid Ground order from switching to a manual printer or a cheaper service', async () => {
    const { paid } = paidGroundOrder();
    await expect(revisePrintProof(paid, 'manual')).rejects.toMatchObject({
      code: 'faster_delivery_required',
    });
    await expect(
      selectPrintShipping(paid, { ...approval, shippingLevel: 'MAIL' }),
    ).rejects.toMatchObject({ code: 'faster_delivery_required' });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('holds a paid upgrade when Ground disappears at release', async () => {
    jest.setSystemTime(deadline);
    const { paid, mail } = paidGroundOrder();
    mockQuote.mockResolvedValueOnce({ cheapest: mail, fastest: express, options: [mail, express] });
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: {
        status: 'held',
        nextAutomaticReleaseAt: null,
        quote: null,
        holdReason: expect.stringContaining('Ground'),
      },
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('disarms automatic release if the live tracked quote exceeds the cap', async () => {
    jest.setSystemTime(deadline);
    const paid = mockCurrentOrder!;
    const changed = { ...express, totalEur: 40.01 };
    mockQuote.mockResolvedValueOnce({ cheapest: changed, options: [changed] });
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: {
        status: 'proof_ready',
        nextAutomaticReleaseAt: null,
        quote: changed,
        lastError: expect.stringContaining('exceeds the per-copy ceiling'),
      },
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('does not silently replace an explicitly upgraded service', async () => {
    jest.setSystemTime(deadline);
    const paid = mockCurrentOrder!;
    const ground = { shippingLevel: 'GROUND', totalEur: 20 };
    paid.fulfillment.quote = {
      ...fulfillment.quote,
      cheapestShippingLevel: ground.shippingLevel,
      options: [
        { ...express, perCopyEur: 15 },
        { ...ground, perCopyEur: 10 },
      ],
    };
    mockQuote.mockResolvedValueOnce({ cheapest: ground, options: [ground] });
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: {
        status: 'proof_ready',
        nextAutomaticReleaseAt: null,
        lastError: expect.stringContaining('selected Lulu service is unavailable'),
      },
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('queues a safe retry for a failure obtaining supplier credentials before POST', async () => {
    jest.setSystemTime(deadline);
    const paid = mockCurrentOrder!;
    mockSubmit.mockRejectedValueOnce(new LuluAuthenticationError(new Error('auth timeout')));
    await expect(submitPrintOrder(paid, approval, 'system', true)).resolves.toMatchObject({
      fulfillment: {
        status: 'proof_ready',
        approvedAt: null,
        nextAutomaticReleaseAt: new Date(deadline.getTime() + 15 * 60_000),
        luluExternalId: orderNumber,
      },
    });
  });

  it('disarms automatic release when staff refresh a changed price or choose a different service', async () => {
    const paid = mockCurrentOrder!;
    const changed = { ...express, totalEur: 31 };
    const ground = { shippingLevel: 'GROUND', totalEur: 20 };
    mockQuote.mockResolvedValueOnce({ cheapest: ground, options: [ground, changed] });
    const refreshed = await refreshPrintShipping(paid, approval);
    expect(refreshed.fulfillment.nextAutomaticReleaseAt).toBeNull();

    paid.fulfillment.nextAutomaticReleaseAt = deadline;
    const quote = paid.fulfillment.quote as PrintQuote;
    await expect(
      selectPrintShipping(paid, {
        confirmationId: quote.confirmationId,
        proofVersion: 1,
        shippingLevel: ground.shippingLevel,
      }),
    ).resolves.toMatchObject({
      fulfillment: { nextAutomaticReleaseAt: null, quote: { shippingLevel: ground.shippingLevel } },
    });
  });

  it('lets the scheduler and immediate approval processing share one reservation', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const paid = mockCurrentOrder!;
    await recordPurchaserPrintProofDecision({ ...customer, decision: 'approve' });
    const shared = { request: { ...paid.request }, fulfillment: { ...paid.fulfillment } };
    mockReleaseCandidates = () => [
      { request: { ...shared.request }, fulfillment: { ...shared.fulfillment } },
    ];
    mockSubmit.mockResolvedValueOnce({
      id: '77',
      status: 'UNPAID',
      externalId: orderNumber,
      tracking: [],
      lines: [{ external_id: orderNumber + '-1', tracking_urls: [] }],
    });
    mockWriteWhere.mockImplementation((condition) => {
      const { params } = new PgDialect().sqlToQuery(condition);
      return !params.includes('proof_ready') || paid.fulfillment.status === 'proof_ready';
    });
    await Promise.all([releaseApprovedLuluOrder(id), releaseDueLuluOrders()]);
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    expect(paid.fulfillment).toMatchObject({
      status: 'submitted',
      luluExternalId: orderNumber,
      nextAutomaticReleaseAt: null,
      vendor: { id: '77', status: 'UNPAID' },
    });
  });
});

describe('Editorial proof decisions', () => {
  const actor = 'editor@example.test';
  const confirmation = {
    justification: '  Compared the PDF pages with the manuscript and verified every paragraph.  ',
    visualReviewConfirmed: true as const,
  };
  const warning: CompletedProof = {
    ...proof,
    qaPassed: false,
    issues: ['chapter_sparse_last_page'],
    findings: [
      {
        code: 'chapter_sparse_last_page',
        severity: 'warning',
        chapterNumber: 1,
        pageNumbers: [10],
        nonEmptyLineCount: 2,
      },
    ],
    correction: {
      available: false,
      attempts: ['chapter 1: compact'],
      algorithm: 'chapter-spacing-v1',
    },
  };
  const fontWarning: CompletedProof = {
    ...proof,
    qaPassed: false,
    issues: ['inline_font_size_override'],
    findings: [{ code: 'inline_font_size_override', severity: 'warning' }],
  };
  const reportedMissing: CompletedProof = {
    ...fontWarning,
    qaCriticalCount: 1,
    issues: [...fontWarning.issues, 'chapter_content_missing'],
    findings: [
      ...fontWarning.findings!,
      {
        code: 'chapter_content_missing',
        severity: 'critical',
        chapterNumber: 2,
        pageNumbers: [13, 18],
      },
    ],
  };
  function blocked() {
    const current = order({ provider: 'manual', status: 'manual_review', proof: warning });
    current.fulfillment.proofSentAt = null;
    current.fulfillment.ticketId = id;
    current.fulfillment.proofReviews = {};
    current.fulfillment.layoutReviews = {};
    mockCurrentOrder = current;
    return current;
  }
  beforeEach(() => {
    jest.clearAllMocks();
    mockWriteWhere.mockReset();
    mockCurrentOrder = undefined;
  });
  afterEach(() => {
    mockCurrentOrder = undefined;
  });
  function identity(current: ReturnType<typeof order>) {
    return { proofVersion: 1, proofIdentity: proofReviewIdentity(current.fulfillment, warning) };
  }
  it('force accepts only the current missing-content finding, preserving evidence and starting normal purchaser review', async () => {
    const current = blocked();
    current.fulfillment.proof = reportedMissing;
    current.request.printingOptions = { directOrderId: confirmationId };
    current.fulfillment.emailVariables = { ...emailVariables, CreditCost: 0, PaidAmountCents: 500 };
    current.fulfillment.authorId = id;
    mockHasPurchaserPrintPayment.mockResolvedValueOnce(true);
    expect(await printOrderView(current)).toMatchObject({
      proof: { canForceAcceptLayout: true, canAcceptLayout: false, qaPassed: false },
    });
    const expected = identity(current);
    const accepted = await forceAcceptLayout(current, expected, actor, confirmation);
    const decision = {
      ...expected,
      actor,
      runId: id,
      acceptedAt: expect.any(String),
      method: 'forced',
      justification: confirmation.justification.trim(),
      visualReviewConfirmed: true,
    };
    expect(accepted.fulfillment).toMatchObject({
      status: 'pending',
      proofVersion: 1,
      runId: id,
      proof: reportedMissing,
      proofSentAt: null,
      proofReviews: {},
      layoutReviews: {
        1: {
          ...decision,
          interior: reportedMissing.interior,
          cover: reportedMissing.cover,
          qaCriticalCount: reportedMissing.qaCriticalCount,
          issues: reportedMissing.issues,
          findings: reportedMissing.findings,
        },
      },
    });
    expect(mockVerifyProof).toHaveBeenCalledTimes(2);
    expect(reviewedProof(accepted.fulfillment)).toMatchObject({
      qaPassed: true,
      qaCriticalCount: 0,
      findings: reportedMissing.findings,
      issues: reportedMissing.issues,
    });
    expect(await printOrderView(accepted)).toMatchObject({
      proof: {
        qaPassed: true,
        findings: reportedMissing.findings,
        canForceAcceptLayout: false,
        layoutAccepted: decision,
      },
    });
    const mail = jest.spyOn(global, 'fetch').mockResolvedValue(
      Response.json({
        success: true,
        data: { deliveryStatus: 'sent', sentAt: new Date().toISOString() },
      }),
    );
    try {
      const sent = await processPrintProof(id);
      expect(sent.fulfillment).toMatchObject({
        status: 'proof_ready',
        proofVersion: 1,
        proof: reportedMissing,
        proofSentAt: expect.any(Date),
        proofReviews: { 1: { proofIdentity: expected.proofIdentity } },
      });
      expect(getPrintProofReview(sent.fulfillment)).toMatchObject({
        status: 'awaiting_response',
        approvedAt: null,
      });
      expect(mockRecheck).not.toHaveBeenCalled();
      expect(mockRender).not.toHaveBeenCalled();
      expect(mockSubmit).not.toHaveBeenCalled();
      expect(mail).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(mail.mock.calls[0][1]?.body))).toMatchObject({
        proofVersion: 1,
        purchaserReview: { windowHours: 24, automaticFulfillment: false },
      });
      expect(String(mail.mock.calls[0][1]?.body)).not.toContain(confirmation.justification.trim());
    } finally {
      mail.mockRestore();
    }
  });

  it('invalidates forced acceptance when the version, run, provider, files or eligible evidence changes', async () => {
    const current = blocked();
    current.fulfillment.proof = reportedMissing;
    const { fulfillment: row } = await forceAcceptLayout(
      current,
      identity(current),
      actor,
      confirmation,
    );
    for (const change of [
      { runId: confirmationId },
      { proofVersion: 2 },
      { provider: 'lulu' },
      { proof: { ...reportedMissing, cover: { ...proofFile, generation: '7' } } },
      { proof: { ...reportedMissing, interior: { ...proofFile, sha256: 'f'.repeat(64) } } },
      { proof: { ...reportedMissing, issues: [...reportedMissing.issues, 'unknown_defect'] } },
      {
        layoutReviews: {
          1: { ...(row.layoutReviews as Record<number, object>)[1], justification: '' },
        },
      },
      {
        layoutReviews: {
          1: { ...(row.layoutReviews as Record<number, object>)[1], visualReviewConfirmed: false },
        },
      },
    ])
      expect(reviewedProof({ ...row, ...change })?.qaPassed).toBe(false);
  });

  it.each([
    warning,
    { ...reportedMissing, findings: undefined },
    { ...reportedMissing, qaCriticalCount: 2 },
    { ...reportedMissing, qaPassed: true },
    { ...reportedMissing, issues: [...reportedMissing.issues, 'unknown_defect'] },
    {
      ...reportedMissing,
      findings: [
        ...reportedMissing.findings!,
        { code: 'unknown_warning', severity: 'warning' as const },
      ],
    },
    ...[
      'cover_geometry_invalid',
      'unexpected_blank_page',
      'interior_text_outside_safe_margins',
      'unknown_critical',
    ].map((code) => ({
      ...reportedMissing,
      qaCriticalCount: 2,
      issues: [...reportedMissing.issues, code],
      findings: [...reportedMissing.findings!, { code, severity: 'critical' as const }],
    })),
  ])('blocks force acceptance with ineligible or inconsistent QA (%#)', async (result) => {
    const current = blocked();
    current.fulfillment.proof = result;
    expect(await printOrderView(current)).toMatchObject({ proof: { canForceAcceptLayout: false } });
    await expect(
      forceAcceptLayout(current, identity(current), actor, confirmation),
    ).rejects.toMatchObject({
      code: 'layout_blocked',
    });
    expect(mockVerifyProof).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it.each([{ proofVersion: 2 }, { proofIdentity: 'f'.repeat(64) }])(
    'requires the current proof version and identity (%#)',
    async (change) => {
      const current = blocked();
      current.fulfillment.proof = reportedMissing;
      await expect(
        forceAcceptLayout(current, { ...identity(current), ...change }, actor, confirmation),
      ).rejects.toMatchObject({
        code: 'layout_unavailable',
      });
      expect(mockVerifyProof).not.toHaveBeenCalled();
      expect(mockWrite).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: 'held' },
    { status: 'cancelled' },
    { status: 'preparing' },
    { holdReason: 'Purchaser objection' },
    { leaseId: id },
    { proofSentAt: new Date() },
    { luluExternalId: orderNumber },
    { vendor: { id: 'existing' } },
  ])('blocks force acceptance of locked or previously sent proofs (%#)', async (change) => {
    const current = blocked();
    current.fulfillment.proof = reportedMissing;
    Object.assign(current.fulfillment, change);
    await expect(
      forceAcceptLayout(current, identity(current), actor, confirmation),
    ).rejects.toMatchObject({
      code: 'layout_unavailable',
    });
    expect(mockVerifyProof).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('requires both file integrity checks and an unchanged order before accepting', async () => {
    const current = blocked();
    current.fulfillment.proof = reportedMissing;
    mockVerifyProof.mockRejectedValueOnce(new Error('PDF integrity check failed'));
    await expect(
      forceAcceptLayout(current, identity(current), actor, confirmation),
    ).rejects.toThrow('PDF integrity check failed');
    expect(mockWrite).not.toHaveBeenCalled();
    mockWriteWhere.mockReturnValueOnce(false);
    await expect(
      forceAcceptLayout(current, identity(current), actor, confirmation),
    ).rejects.toMatchObject({ code: 'stale_print_attempt' });
    expect(current.fulfillment.layoutReviews).toEqual({});
  });

  it('rechecks the same PDF and requires editorial acceptance before starting purchaser review', async () => {
    const current = blocked();
    current.fulfillment.proof = reportedMissing;
    current.request.printingOptions = { directOrderId: confirmationId };
    current.fulfillment.emailVariables = { ...emailVariables, CreditCost: 0, PaidAmountCents: 500 };
    current.fulfillment.authorId = id;
    mockHasPurchaserPrintPayment.mockResolvedValueOnce(true);
    expect(await printOrderView(current)).toMatchObject({
      proof: {
        canRecheckLayout: true,
        canAcceptLayout: false,
        canForceAcceptLayout: true,
        qaPassed: false,
      },
    });
    await expect(reviewLayout(current, identity(current), actor, false)).rejects.toMatchObject({
      code: 'layout_blocked',
    });
    mockRecheck.mockResolvedValueOnce(fontWarning);
    const rechecked = await recheckLayout(current, identity(current), actor);
    expect(rechecked.fulfillment).toMatchObject({
      status: 'manual_review',
      proofVersion: 1,
      runId: id,
      proof: reportedMissing,
      proofSentAt: null,
      proofReviews: {},
      layoutReviews: { 1: { manuscriptRecheck: { actor, runId: id, proofVersion: 1 } } },
    });
    expect(await printOrderView(rechecked)).toMatchObject({
      proof: {
        canRecheckLayout: false,
        canAcceptLayout: true,
        canForceAcceptLayout: false,
        qaPassed: false,
        findings: fontWarning.findings,
      },
    });
    const accepted = await reviewLayout(rechecked, identity(rechecked), actor, false);
    expect(accepted.fulfillment.proof).toEqual(reportedMissing);
    expect(reviewedProof(accepted.fulfillment)?.qaPassed).toBe(true);
    expect(reviewedProof({ ...accepted.fulfillment, runId: confirmationId })?.qaPassed).toBe(false);
    const mail = jest.spyOn(global, 'fetch').mockResolvedValue(
      Response.json({
        success: true,
        data: { deliveryStatus: 'sent', sentAt: new Date().toISOString() },
      }),
    );
    try {
      const sent = await processPrintProof(id);
      expect(sent.fulfillment).toMatchObject({
        status: 'proof_ready',
        proofVersion: 1,
        proof: reportedMissing,
        proofSentAt: expect.any(Date),
        proofReviews: { 1: { proofIdentity: identity(current).proofIdentity } },
      });
      expect(getPrintProofReview(sent.fulfillment)).toMatchObject({
        status: 'awaiting_response',
        approvedAt: null,
      });
      expect(mockRecheck).toHaveBeenCalledTimes(1);
      expect(mockRender).not.toHaveBeenCalled();
      expect(mockSubmit).not.toHaveBeenCalled();
      expect(mail).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(mail.mock.calls[0][1]?.body))).toMatchObject({
        proofVersion: 1,
        variables: { PaidAmountCents: 500 },
        purchaserReview: { windowHours: 24, automaticFulfillment: false },
      });
    } finally {
      mail.mockRestore();
    }
  });
  it.each([
    [reportedMissing, 'print_manuscript_unverified'],
    [{ ...proof, findings: undefined }, 'print_manuscript_unverified'],
    [{ ...proof, findings: [], cover: { ...proofFile, generation: '7' } }, 'print_proof_mismatch'],
  ])(
    'keeps the original blocked proof when the recheck cannot clear it (%#)',
    async (result, code) => {
      const current = blocked();
      current.fulfillment.proof = reportedMissing;
      mockRecheck.mockResolvedValueOnce(result);
      await expect(recheckLayout(current, identity(current), actor)).rejects.toMatchObject({
        code,
      });
      expect(mockWrite).not.toHaveBeenCalled();
      expect(current.fulfillment.proof).toEqual(reportedMissing);
    },
  );
  it('queues the same proof when the manuscript recheck clears the only finding', async () => {
    const current = blocked();
    const original = {
      ...reportedMissing,
      issues: ['chapter_content_missing'],
      findings: reportedMissing.findings!.slice(1),
    };
    current.fulfillment.proof = original;
    mockRecheck.mockResolvedValueOnce({ ...proof, findings: [] });
    const queued = await recheckLayout(current, identity(current), actor);
    expect(queued.fulfillment).toMatchObject({
      status: 'pending',
      proofVersion: 1,
      runId: id,
      proof: original,
      proofSentAt: null,
    });
    expect(reviewedProof(queued.fulfillment)?.qaPassed).toBe(true);
    expect(mockRender).not.toHaveBeenCalled();
  });
  it('keeps another critical defect out of both the recheck and acceptance paths', async () => {
    const current = blocked();
    current.fulfillment.proof = {
      ...reportedMissing,
      qaCriticalCount: 2,
      issues: [...reportedMissing.issues, 'cover_geometry_invalid'],
      findings: [
        ...reportedMissing.findings!,
        { code: 'cover_geometry_invalid', severity: 'critical' },
      ],
    };
    expect(await printOrderView(current)).toMatchObject({
      proof: { canRecheckLayout: false, canAcceptLayout: false, qaPassed: false },
    });
    await expect(recheckLayout(current, identity(current), actor)).rejects.toMatchObject({
      code: 'layout_recheck_unavailable',
    });
    expect(mockRecheck).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });
  it('keeps acceptance separate from raw QA and invalidates it on any file or run change', async () => {
    const current = blocked();
    await expect(reviewLayout(current, identity(current), actor, true)).rejects.toMatchObject({
      code: 'layout_exhausted',
    });
    const result = await reviewLayout(current, identity(current), actor, false);
    const row = result.fulfillment;
    expect(row).toMatchObject({
      status: 'pending',
      proofSentAt: null,
      proofReviews: {},
      proof: { qaPassed: false },
      layoutReviews: { 1: { actor, runId: id } },
    });
    expect(reviewedProof(row)?.qaPassed).toBe(true);
    for (const change of [
      { runId: confirmationId },
      { proofVersion: 2 },
      { provider: 'lulu' },
      { proof: { ...warning, cover: { ...proofFile, generation: '7' } } },
      { proof: { ...warning, interior: { ...proofFile, sha256: 'f'.repeat(64) } } },
    ])
      expect(reviewedProof({ ...row, ...change })?.qaPassed).toBe(false);
  });
  it.each([
    'chapter_content_missing',
    'unexpected_blank_page',
    'unknown_critical',
    'cover_geometry_invalid',
    'interior_text_outside_safe_margins',
  ])('blocks mixed editorial and critical results (%s)', async (code) => {
    const current = blocked();
    current.fulfillment.proof = {
      ...warning,
      findings: [...warning.findings!, { code, severity: 'critical' }],
    };
    await expect(reviewLayout(current, identity(current), actor, false)).rejects.toMatchObject({
      code: 'layout_blocked',
    });
    await expect(reviewLayout(current, identity(current), actor, true)).rejects.toMatchObject({
      code: 'layout_exhausted',
    });
    expect(mockWrite).not.toHaveBeenCalled();
  });
  it('allows one frozen-source correction for a legacy sparse failure without trusting legacy issue codes for acceptance', async () => {
    const current = blocked();
    current.fulfillment.proof = {
      ...proof,
      issues: ['chapter_sparse_last_page'],
      qaPassed: false,
      qaCriticalCount: 1,
    };
    await expect(reviewLayout(current, identity(current), actor, false)).rejects.toMatchObject({
      code: 'layout_blocked',
    });
    const corrected = await reviewLayout(current, identity(current), actor, true);
    expect(corrected.fulfillment).toMatchObject({
      proofVersion: 2,
      priorSourceRunId: id,
      proof: null,
      quote: null,
      status: 'pending',
    });
    expect(corrected.fulfillment.runId).not.toBe(id);
    expect(mockSubmit).not.toHaveBeenCalled();
  });
  it('reissues only an undisputed historical paid square proof without a delivery review', async () => {
    const current = squareOrder({ creditsSpent: 10 });
    current.fulfillment.proofReviews = {};
    await expect(revisePrintProof(current)).resolves.toMatchObject({
      fulfillment: { proofVersion: 2, status: 'pending', proofSentAt: null, proof: null },
    });
    current.fulfillment.holdReason = 'Customer objection';
    await expect(revisePrintProof(current)).rejects.toMatchObject({
      code: 'square_revision_required',
    });
  });
  it.each([false, true])(
    'resumes Lulu cover validation after accepting the same proof (forced: %s)',
    async (force) => {
      const current = blocked();
      current.fulfillment.provider = 'lulu';
      current.fulfillment.proof = {
        ...fulfillment.proof,
        ...reportedMissing,
        coverValidationId: undefined,
      };
      if (!force) {
        mockRecheck.mockResolvedValueOnce(fontWarning);
        await recheckLayout(current, identity(current), actor);
        expect(mockRecheck).toHaveBeenCalledWith(
          expect.objectContaining({ provider: 'lulu', runId: id }),
          fulfillment.proof.coverDimensions,
          undefined,
        );
      }
      const approved = force
        ? await forceAcceptLayout(current, identity(current), actor, confirmation)
        : await reviewLayout(current, identity(current), actor, false);
      expect(approved.fulfillment).toMatchObject({
        proofVersion: 1,
        quote: null,
        proof: {
          luluPreparation: { interiorValidationId: '111', renderedProof: { qaPassed: false } },
        },
      });
      expect(mockRender).not.toHaveBeenCalled();
      jest.replaceProperty(process, 'env', {
        ...process.env,
        LULU_PRINT_ENVIRONMENT: 'sandbox',
        LULU_PAPERBACK_POD_PACKAGE_ID: LULU_SKUS.paperback,
      });
      try {
        approved.fulfillment.creditsSpent = 10;
        approved.fulfillment.authorId = id;
        mockCurrentOrder = approved;
        mockHasPurchaserPrintPayment.mockResolvedValue(true);
        mockQuote.mockResolvedValue({ cheapest: express, options: [express] });
        mockValidate.mockResolvedValue('new-cover-id');
        const mail = jest.spyOn(global, 'fetch').mockResolvedValue(
          Response.json({
            success: true,
            data: { deliveryStatus: 'sent', sentAt: new Date().toISOString() },
          }),
        );
        const sent = await processPrintProof(id);
        expect(sent.fulfillment).toMatchObject({
          status: 'proof_ready',
          proofVersion: 1,
          proof: { ...reportedMissing, coverValidationId: 'new-cover-id' },
          proofSentAt: expect.any(Date),
        });
        expect(mockValidate).toHaveBeenCalledTimes(1);
        expect(mockValidate.mock.calls[0][0]).toBe('cover');
        expect(mockRender).not.toHaveBeenCalled();
        expect(mail).toHaveBeenCalledTimes(1);
        expect(reviewedProof(sent.fulfillment)?.qaPassed).toBe(true);
      } finally {
        jest.restoreAllMocks();
      }
    },
  );
});
