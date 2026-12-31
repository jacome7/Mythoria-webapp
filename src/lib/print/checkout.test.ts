/** @jest-environment node */
import { authors, creditLedger, printFulfillments, printRequests } from '@/db/schema';
import { LULU_SKUS } from '@/lib/lulu/products';
import { PREMIUM_SQUARE_PACKAGE } from './premium-edition';

const mockStatements: unknown[] = [];
const mockInserts = jest.fn();
const mockValues = jest.fn();
const mockUpdates = jest.fn();
const mockUpdateSet = jest.fn();
const mockLoadManifest = jest.fn();
const mockTransaction = jest.fn();
const mockFetch = jest.fn();
const mockQuoteLuluOrderOptions = jest.fn();
const mockOrderNumberLookup = jest.fn();
const mockConsumeDirectOrder = jest.fn();

function mockBuilder() {
  const builder: unknown = new Proxy(
    {},
    {
      get(_target, operation) {
        if (operation === 'then') {
          return (resolve: (value: unknown) => unknown) =>
            Promise.resolve(mockStatements.shift()).then(resolve);
        }
        return () => builder;
      },
    },
  );
  return builder;
}

jest.mock('@/db', () => ({
  db: {
    transaction: (...args: unknown[]) => mockTransaction(...args),
    select: () => mockBuilder(),
    update: () => mockBuilder(),
  },
}));
jest.mock('@/lib/premium-children-book/storage', () => ({
  loadPublishedPremiumBook: (...args: unknown[]) => mockLoadManifest(...args),
}));
jest.mock('@/lib/direct-payments', () => ({
  ...jest.requireActual('@/lib/direct-payments'),
  consumeDirectOrder: (...args: unknown[]) => mockConsumeDirectOrder(...args),
}));
jest.mock('@/lib/direct-payments/orders', () => ({
  ...jest.requireActual('@/lib/direct-payments/orders'),
  hasOpenDirectRefund: jest.fn().mockResolvedValue(false),
}));
jest.mock('@/lib/lulu/client', () => ({
  ...jest.requireActual('@/lib/lulu/client'),
  quoteLuluOrderOptions: (...args: unknown[]) => mockQuoteLuluOrderOptions(...args),
}));
jest.mock('@/config/environment', () => ({
  getEnvironmentConfig: () => ({
    admin: { apiUrl: 'https://admin.test', apiKey: 'admin-key' },
    storyGeneration: { apiKey: 'sgw-key' },
    notification: { apiKey: 'notification-key' },
  }),
}));

import {
  getCheckoutDeliveryOptions,
  getPrintSettings,
  getPublicPrintOptions,
  recoverPrintCheckout,
  startPrintCheckout,
  validateDirectPrintSelection,
} from './checkout';
import { validateLuluShipping } from './contracts';
import {
  createAdminPrintOrder,
  createStaffPrintProof,
  recoverAdminPrintOrder,
  recoverLegacyPrintOrderLink,
} from './staff-proof';

const storyId = '32c3cb83-00c2-4933-972b-916ec8065f18';
const shippingId = '8d9f18f9-6a1f-4acd-ac13-a4da2b998cee';
const intentId = 'bac88002-1d44-4451-9285-d4bd2485a4ec';
const orderId = 'e3c00abe-c343-428e-9b0e-138fe8e3d3a0';
const ticketId = 'b53517fe-a406-493b-bda7-9cad123bd371';
const directOrderId = 'c63517fe-a406-493b-bda7-9cad123bd372';
const revision = 'b63517fe-a406-493b-bda7-9cad123bd372';
const premiumBook = {
  version: 1,
  type: 'premium_children',
  state: 'published',
  revision,
  manifest: {
    key: `${storyId}/premium/revisions/${revision}/manifest.json`,
    generation: '33',
    sha256: 'a'.repeat(64),
    bytes: 1024,
  },
};
const squareStory = {
  storyId,
  title: 'Story',
  authorId: 'author',
  chapterCount: 9,
  features: { premiumBook },
};

describe('paid print checkout recovery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PRINT_PROOF_BUCKET: 'private-print-proofs',
      PRINT_INTERNAL_AUDIENCE: 'https://webapp.test',
      PRINT_ADMIN_SERVICE_ACCOUNT: 'admin@test.example',
      PRINT_SCHEDULER_SERVICE_ACCOUNT: 'scheduler@test.example',
    });
    mockStatements.length = 0;
    delete process.env.LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES;
    mockOrderNumberLookup.mockResolvedValue([]);
    mockConsumeDirectOrder.mockResolvedValue({ id: directOrderId, priceCents: 2700 });
    mockLoadManifest.mockResolvedValue({ format: { pageCount: 32 } });
    mockTransaction.mockImplementation(async (callback) =>
      callback({
        execute: jest.fn().mockResolvedValue(undefined),
        select: (selection?: { conflictingPrintRequestId?: unknown }) =>
          selection && 'snapshot' in selection
            ? { from: () => ({ innerJoin: () => ({ where: () => [] }) }) }
            : selection?.conflictingPrintRequestId
              ? { from: () => ({ where: () => ({ limit: mockOrderNumberLookup }) }) }
              : mockBuilder(),
        update: (table: unknown) => {
          mockUpdates(table);
          return {
            set: (values: unknown) => {
              mockUpdateSet(table, values);
              return mockBuilder();
            },
          };
        },
        insert: (table: unknown) => {
          mockInserts(table);
          return {
            values: (values: unknown) => {
              mockValues(table, values);
              return mockBuilder();
            },
          };
        },
      }),
    );
    jest.spyOn(global, 'fetch').mockImplementation(mockFetch);
  });

  afterEach(() => jest.restoreAllMocks());

  function configureSquare(approved = true, mode = 'manual') {
    process.env.LULU_PREMIUM_SQUARE_POD_PACKAGE_ID = PREMIUM_SQUARE_PACKAGE;
    process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
    process.env.LULU_PRINT_CLIENT_KEY = 'fixture';
    process.env.LULU_PRINT_CLIENT_SECRET = 'test-only';
    process.env.LULU_PRINT_CONTACT_EMAIL = 'test@example.test';
    if (approved) process.env.PREMIUM_SQUARE_PRINT_APPROVAL = `${mode}:physical-proof-1`;
    else delete process.env.PREMIUM_SQUARE_PRINT_APPROVAL;
  }

  it.each([
    ['none', false],
    ['lulu', false],
    ['none', true],
    ['lulu', true],
  ] as const)(
    'resolves square options with default %s and physical approval %s',
    async (defaultProvider, approved) => {
      configureSquare(approved, defaultProvider === 'none' ? 'manual' : 'sandbox');
      mockStatements.push(
        [
          {
            defaultProvider,
            maxEurPerCopy: defaultProvider === 'none' ? '0' : '25',
            hardcoverEnabled: true,
          },
        ],
        [squareStory],
      );
      await expect(getPublicPrintOptions({ storyId, authorId: 'author' })).resolves.toEqual({
        proofReviewHours: 24,
        automaticLuluRelease: false,
        paperbackAvailable: false,
        hardcoverAvailable: approved,
        luluDefault: defaultProvider === 'lulu',
        fasterDeliveryCents: null,
        squareEditionRevision: approved ? revision : undefined,
        squareLuluCustomerCountries: [],
      });
      expect(mockLoadManifest).toHaveBeenCalledTimes(Number(approved));
    },
  );

  it('keeps a matching Lulu approval valid when only the default changes to manual', async () => {
    configureSquare(true, 'sandbox');
    for (const defaultProvider of ['lulu', 'none']) {
      mockStatements.push(
        [{ defaultProvider, maxEurPerCopy: '25', hardcoverEnabled: true }],
        [squareStory],
      );
      await expect(getPublicPrintOptions({ storyId, authorId: 'author' })).resolves.toMatchObject({
        luluDefault: defaultProvider === 'lulu',
        hardcoverAvailable: true,
        squareEditionRevision: revision,
      });
    }
  });

  it.each([
    ['lulu', true, true],
    ['lulu', false, false],
    ['none', true, false],
  ])(
    'uses the automation switch only when %s is the current default',
    async (provider, flag, expected) => {
      mockStatements.push([{ defaultProvider: provider, automaticLuluRelease: flag }]);
      await expect(getPrintSettings()).resolves.toMatchObject({ automaticLuluRelease: expected });
    },
  );

  it('advertises only approved pilot destinations served by an active print partner', async () => {
    configureSquare(true, 'sandbox');
    process.env.LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES = 'PT,ES,DE';
    mockStatements.push(
      [{ defaultProvider: 'none', maxEurPerCopy: '25', hardcoverEnabled: true }],
      [squareStory],
      [{ availableCountries: ['PT', 'FR'] }, { availableCountries: ['DE'] }],
    );
    await expect(getPublicPrintOptions({ storyId, authorId: 'author' })).resolves.toMatchObject({
      hardcoverAvailable: true,
      luluDefault: false,
      squareLuluCustomerCountries: ['PT', 'DE'],
    });
  });

  it.each(['manual', 'production'])(
    'does not allow Lulu checkout in sandbox with a %s approval',
    async (approval) => {
      configureSquare(true, approval);
      mockStatements.push(
        [{ defaultProvider: 'lulu', maxEurPerCopy: '25', hardcoverEnabled: true }],
        [squareStory],
      );
      await expect(getPublicPrintOptions({ storyId, authorId: 'author' })).resolves.toMatchObject({
        hardcoverAvailable: false,
      });
      expect(mockLoadManifest).not.toHaveBeenCalled();
    },
  );

  const buyer = { authorId: 'author', displayName: 'Name', email: 'buyer@example.test' };
  const squareForm = {
    storyId,
    shippingId,
    intentId,
    directOrderId,
    numberOfCopies: 2,
    printingOption: { serviceCode: 'printedHardCover' as const, editionRevision: revision },
    recipient: {
      name: 'Recipient',
      email: 'recipient@example.test',
      phone_number: '+351210000000',
    },
  };

  const fasterForm = {
    ...squareForm,
    deliveryPriority: 'faster' as const,
    printingOption: { serviceCode: 'printedSoftCover' as const },
    numberOfCopies: 3,
  };
  const economy = {
    shippingLevel: 'MAIL',
    totalEur: 62,
    estimatedArrival: { earliest: '2026-12-20', latest: '2026-12-30' },
  };
  const ground = {
    shippingLevel: 'GROUND',
    totalEur: 75,
    estimatedArrival: { earliest: '2026-12-18', latest: '2026-12-25' },
  };

  function configureA5Lulu() {
    process.env.LULU_PAPERBACK_POD_PACKAGE_ID = LULU_SKUS.paperback;
    process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
    process.env.LULU_PRINT_CLIENT_KEY = 'test-key';
    process.env.LULU_PRINT_CLIENT_SECRET = 'test-only';
    process.env.LULU_PRINT_CONTACT_EMAIL = 'test@example.test';
  }

  function stageA5Selection(defaultProvider = 'lulu', maxEurPerCopy = '30') {
    mockStatements.push(
      [{ storyId, title: 'Story', chapterCount: 6 }],
      [
        {
          addressId: shippingId,
          country: 'PT',
          line1: 'Rua 1',
          city: 'Lisboa',
          postalCode: '1000-001',
        },
      ],
      [{ id: 'provider', availableCountries: ['PT'] }],
      [{ defaultProvider, maxEurPerCopy }],
    );
  }

  function stageFasterCheckout(defaultProvider = 'lulu') {
    mockStatements.push([]);
    stageA5Selection(defaultProvider);
  }

  it('returns the saved destination and fulfillment mode for an eligible UK order', async () => {
    mockStatements.push(
      [{ storyId, chapterCount: 6 }],
      [
        {
          addressId: shippingId,
          country: 'GB',
          line1: '10 Example Street',
          city: 'London',
          postalCode: 'SW1A 1AA',
        },
      ],
      [{ id: 'provider', availableCountries: ['GB'] }],
      [{ defaultProvider: 'none' }],
    );

    await expect(
      validateDirectPrintSelection({ ...fasterForm, deliveryPriority: 'normal' }, buyer, storyId, {
        format: 'softcover',
        copies: fasterForm.numberOfCopies,
        delivery: 'mail',
      }),
    ).resolves.toMatchObject({ destination: { country: 'GB', providerMode: 'manual' } });
  });

  it('advertises Faster in cents when availability and Lulu checkout are both enabled', async () => {
    configureA5Lulu();
    mockStatements.push(
      [{ defaultProvider: 'lulu', maxEurPerCopy: '30', groundEnabled: true }],
      [{ defaultProvider: 'none', maxEurPerCopy: '30', groundEnabled: true }],
      [{ defaultProvider: 'lulu', maxEurPerCopy: '30', groundEnabled: false }],
    );
    await expect(getPublicPrintOptions()).resolves.toMatchObject({ fasterDeliveryCents: 900 });
    await expect(getPublicPrintOptions()).resolves.toMatchObject({ fasterDeliveryCents: null });
    await expect(getPublicPrintOptions()).resolves.toMatchObject({ fasterDeliveryCents: null });
    expect(mockQuoteLuluOrderOptions).not.toHaveBeenCalled();
  });

  it('preflights the selected copy count, address and A5 package without reserving or debiting', async () => {
    configureA5Lulu();
    mockStatements.push([{ defaultProvider: 'lulu', maxEurPerCopy: '30', groundEnabled: true }]);
    stageA5Selection();
    mockQuoteLuluOrderOptions.mockResolvedValueOnce({
      cheapest: economy,
      options: [economy, ground],
    });

    await expect(getCheckoutDeliveryOptions(fasterForm, buyer)).resolves.toEqual({
      fasterDeliveryCents: 900,
    });
    expect(mockQuoteLuluOrderOptions).toHaveBeenCalledWith({
      podPackageId: LULU_SKUS.paperback,
      pageCount: 32,
      copies: 3,
      shippingAddress: {
        country_code: 'PT',
        postcode: '1000-001',
        street1: 'Rua 1',
        city: 'Lisboa',
        phone_number: fasterForm.recipient.phone_number,
      },
    });
    expect(mockInserts).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['GROUND is absent', economy, [economy, { ...ground, shippingLevel: 'EXPRESS' }]],
    ['GROUND costs too much', economy, [economy, { ...ground, totalEur: 90.01 }]],
    ['GROUND is already cheapest', ground, [ground]],
    [
      'GROUND ties the cheapest price',
      economy,
      [economy, { ...ground, totalEur: economy.totalEur }],
    ],
    [
      'GROUND has no delivery improvement',
      economy,
      [economy, { ...ground, estimatedArrival: economy.estimatedArrival }],
    ],
  ] as const)(
    'rejects Faster before reserving or debiting when %s',
    async (_, cheapest, options) => {
      configureA5Lulu();
      stageFasterCheckout();
      mockQuoteLuluOrderOptions.mockResolvedValueOnce({ cheapest, options });

      await expect(startPrintCheckout(fasterForm, buyer)).rejects.toMatchObject({
        code: 'faster_delivery_unavailable',
      });
      expect(mockInserts).not.toHaveBeenCalled();
      expect(mockFetch).not.toHaveBeenCalled();
    },
  );

  it('rejects a new Faster selection when the independent availability is disabled', async () => {
    configureA5Lulu();
    stageA5Selection();
    mockStatements.push([{ defaultProvider: 'lulu', maxEurPerCopy: '30', groundEnabled: false }]);
    await expect(
      validateDirectPrintSelection(fasterForm, buyer, storyId, {
        format: 'softcover',
        copies: 3,
        delivery: 'ground',
      }),
    ).rejects.toMatchObject({ code: 'delivery_unavailable' });
    expect(mockQuoteLuluOrderOptions).not.toHaveBeenCalled();
    expect(mockInserts).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('freezes and recovers Faster checkout, charging the addon once across three copies', async () => {
    configureA5Lulu();
    stageFasterCheckout();
    mockConsumeDirectOrder.mockResolvedValueOnce({
      id: directOrderId,
      priceCents: 7800,
      capturedAt: new Date('2026-12-19T23:59:59Z'),
    });
    const request = {
      id: orderId,
      storyId,
      shippingId,
      requestedAt: new Date(),
      printingOptions: { deliveryPriority: 'faster', fasterDeliveryCents: 900, directOrderId },
    };
    const staged = {
      status: 'awaiting_ticket',
      authorId: buyer.authorId,
      creditsSpent: 0,
      copies: 3,
      binding: 'paperback',
      shippingSnapshot: { addressId: shippingId, buyerRecipient: fasterForm.recipient },
    };
    const paid = { ...staged, status: 'pending', ticketId };
    mockStatements.push([request], [staged], undefined);
    mockQuoteLuluOrderOptions.mockResolvedValueOnce({
      cheapest: economy,
      options: [economy, ground],
    });
    mockFetch.mockRejectedValueOnce(new Error('connection dropped after ticket creation'));

    await expect(startPrintCheckout(fasterForm, buyer)).rejects.toMatchObject({
      code: 'print_ticket_pending',
    });
    expect(mockValues).toHaveBeenCalledWith(
      printRequests,
      expect.objectContaining({
        printingOptions: expect.objectContaining({
          deliveryPriority: 'faster',
          fasterDeliveryCents: 900,
          directOrderId,
          paidAmountCents: 7800,
          christmasDeliveryBy: '2026-12-24',
        }),
      }),
    );
    expect(mockInserts.mock.calls.flat()).not.toContain(creditLedger);

    mockStatements.push([{ request, fulfillment: staged }]);
    await expect(
      startPrintCheckout({ ...fasterForm, deliveryPriority: 'normal' }, buyer),
    ).rejects.toMatchObject({
      code: 'print_intent_conflict',
    });

    delete process.env.LULU_PRINT_CLIENT_KEY;
    mockStatements.push(
      [{ request, fulfillment: staged }],
      [staged],
      [{ id: directOrderId }],
      [paid],
    );
    mockFetch.mockResolvedValueOnce(
      Response.json({ id: ticketId, metadata: { printRequestId: orderId } }),
    );
    await expect(
      recoverPrintCheckout({ storyId, intentId }, buyer.authorId),
    ).resolves.toMatchObject({ request, fulfillment: paid });
    expect(mockConsumeDirectOrder).toHaveBeenCalledTimes(1);
    expect(mockConsumeDirectOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: directOrderId,
        options: { format: 'softcover', copies: 3, delivery: 'ground' },
      }),
      expect.anything(),
    );
    expect(mockQuoteLuluOrderOptions).toHaveBeenCalledTimes(1);
  });

  function stageSquareCheckout({
    defaultProvider = 'none',
    maxEurPerCopy = '0',
    country = 'PT',
  } = {}) {
    mockStatements.push(
      [],
      [squareStory],
      [
        {
          addressId: shippingId,
          country,
          line1: 'Rua 1',
          city: 'Lisboa',
          postalCode: '1000-001',
        },
      ],
      [{ id: 'provider', availableCountries: [country] }],
      [{ defaultProvider, maxEurPerCopy, hardcoverEnabled: true }],
    );
  }

  it.each([
    { pageCount: 32, approval: 'matching Lulu', luluConfigured: true },
    { pageCount: 33, approval: 'manual-only', luluConfigured: false },
  ])(
    'freezes the $pageCount-page manual edition at the existing price with $approval approval',
    async ({ pageCount, luluConfigured }) => {
      if (luluConfigured) {
        configureSquare(true, 'sandbox');
      } else {
        delete process.env.LULU_PRINT_ENVIRONMENT;
        delete process.env.LULU_PREMIUM_SQUARE_POD_PACKAGE_ID;
        delete process.env.LULU_PRINT_CLIENT_KEY;
        delete process.env.LULU_PRINT_CLIENT_SECRET;
        delete process.env.LULU_PRINT_CONTACT_EMAIL;
        process.env.PREMIUM_SQUARE_PRINT_APPROVAL = 'manual:physical-proof-1';
      }
      mockLoadManifest.mockResolvedValue({ format: { pageCount } });
      stageSquareCheckout();
      const request = {
        id: orderId,
        storyId,
        shippingId,
        requestedAt: new Date(),
        printingOptions: { directOrderId },
      };
      mockConsumeDirectOrder.mockResolvedValueOnce({ id: directOrderId, priceCents: 6700 });
      const staged = {
        authorId: buyer.authorId,
        creditsSpent: 0,
        status: 'awaiting_ticket',
        binding: 'hardcover',
      };
      const paid = { ...staged, ticketId, status: 'pending' };
      mockStatements.push(
        [request],
        [staged],
        undefined,
        [staged],
        [{ id: directOrderId }],
        [paid],
      );
      mockFetch.mockResolvedValueOnce(
        Response.json({ id: ticketId, metadata: { printRequestId: orderId } }),
      );
      await expect(startPrintCheckout(squareForm, buyer)).resolves.toMatchObject({
        fulfillment: paid,
      });
      expect(mockValues).toHaveBeenCalledWith(
        printRequests,
        expect.objectContaining({
          printingOptions: expect.objectContaining({
            paidAmountCents: 6700,
            extraChapters: 0,
            premiumEdition: {
              profile: 'premium_square_casewrap',
              manuscriptPageCount: pageCount,
              pageCount: 33,
              premiumBook,
            },
          }),
        }),
      );
      expect(mockValues).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          provider: 'manual',
          binding: 'hardcover',
          creditsSpent: 0,
        }),
      );
      expect(mockConsumeDirectOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: directOrderId,
          options: { format: 'square', copies: 2, delivery: 'mail' },
        }),
        expect.anything(),
      );
    },
  );

  it('refuses a reading proof before reserving a ticket or charging for an approved hardcover', async () => {
    configureSquare();
    stageSquareCheckout();
    mockLoadManifest.mockResolvedValue({ format: { pageCount: 33 }, readingProof: { version: 1 } });
    await expect(startPrintCheckout(squareForm, buyer)).rejects.toMatchObject({
      code: 'print_edition_changed',
    });
    expect(mockValues).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('fails before ticketing or charging for unapproved sales, stale editions, or a paperback downgrade', async () => {
    configureSquare(false);
    stageSquareCheckout();
    await expect(startPrintCheckout(squareForm, buyer)).rejects.toMatchObject({
      code: 'square_print_unavailable',
    });
    mockStatements.length = 0;
    configureSquare();
    stageSquareCheckout();
    await expect(
      startPrintCheckout(
        { ...squareForm, printingOption: { serviceCode: 'printedHardCover' } },
        buyer,
      ),
    ).rejects.toMatchObject({ code: 'print_edition_changed' });
    mockStatements.length = 0;
    stageSquareCheckout();
    await expect(
      startPrintCheckout(
        { ...squareForm, printingOption: { serviceCode: 'printedSoftCover' } },
        buyer,
      ),
    ).rejects.toMatchObject({ code: 'square_print_unavailable' });
    expect(mockValues).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('requires carrier details before charging for a manual ticket in an approved square pilot destination', async () => {
    configureSquare(true, 'sandbox');
    process.env.LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES = 'PT';
    stageSquareCheckout({ maxEurPerCopy: '25' });
    await expect(
      startPrintCheckout({ ...squareForm, recipient: undefined }, buyer),
    ).rejects.toMatchObject({
      code: 'shipping_details_required',
    });
    expect(mockInserts).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects a Lulu-default square checkout outside the approved destination list before reserving', async () => {
    configureSquare(true, 'sandbox');
    process.env.LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES = 'PT';
    stageSquareCheckout({ defaultProvider: 'lulu', maxEurPerCopy: '25', country: 'ES' });
    await expect(startPrintCheckout(squareForm, buyer)).rejects.toMatchObject({
      code: 'square_lulu_country_unavailable',
    });
    expect(mockInserts).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('keeps a Spain province name intact when sending a validated address to Lulu', () => {
    expect(
      validateLuluShipping({
        name: 'Test Recipient',
        street1: 'Paseo del Prado 1',
        city: 'Madrid',
        postcode: '28014',
        country_code: 'ES',
        state_code: 'Madrid',
        phone_number: '+34600000000',
        email: 'print@example.test',
      }).state_code,
    ).toBe('Madrid');
  });

  it.each([
    [{ line1: 'X'.repeat(31) }, {}, 'each shipping address line'],
    [{ line2: 'X'.repeat(31) }, {}, 'each shipping address line'],
    [{ city: 'X'.repeat(31) }, {}, 'the city'],
    [{}, { name: 'X'.repeat(36) }, '35 characters'],
    [{}, { phone_number: '+351' + '2'.repeat(17) }, '8 to 20 characters'],
    [{ country: 'ES', stateRegion: '' }, {}, 'province name or short code'],
  ])(
    'rejects invalid Lulu shipping before creating a print order',
    async (address, recipient, message) => {
      process.env.LULU_PAPERBACK_POD_PACKAGE_ID = LULU_SKUS.paperback;
      process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
      process.env.LULU_PRINT_CLIENT_KEY = 'test-key';
      process.env.LULU_PRINT_CLIENT_SECRET = 'test-only';
      process.env.LULU_PRINT_CONTACT_EMAIL = 'test@example.test';
      const country = 'country' in address ? address.country : 'PT';
      mockStatements.push(
        [],
        [{ storyId, title: 'Story', chapterCount: 4 }],
        [
          {
            addressId: shippingId,
            country,
            line1: 'Rua 1',
            city: 'Lisboa',
            postalCode: '1000-001',
            ...address,
          },
        ],
        [{ id: 'provider', availableCountries: [country] }],
        [{ defaultProvider: 'lulu' }],
      );

      await expect(
        startPrintCheckout(
          {
            storyId,
            shippingId,
            intentId,
            directOrderId,
            numberOfCopies: 1,
            printingOption: { serviceCode: 'printedSoftCover' },
            recipient: {
              name: 'Name',
              email: 'author@example.test',
              phone_number: '+351210000000',
              ...recipient,
            },
          },
          { authorId: 'author', displayName: 'Name', email: 'author@example.test' },
        ),
      ).rejects.toMatchObject({
        code: 'shipping_details_required',
        message: expect.stringContaining(message),
      });
      expect(mockInserts).not.toHaveBeenCalled();
      expect(mockFetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['recipient', 'Inês Exemplo', 'Other Name'],
    ['account', undefined, 'Inês Exemplo'],
  ])(
    'rejects the %s name in the street before creating an order',
    async (_, recipientName, displayName) => {
      mockStatements.push(
        [],
        [{ storyId, title: 'Story', chapterCount: 4 }],
        [{ addressId: shippingId, country: 'PT', line1: ' INES   EXEMPLO ', line2: 'Rua Nova 1' }],
      );

      await expect(
        startPrintCheckout(
          {
            storyId,
            shippingId,
            intentId,
            directOrderId,
            numberOfCopies: 1,
            printingOption: { serviceCode: 'printedSoftCover' },
            ...(recipientName && {
              recipient: {
                name: recipientName,
                email: 'author@example.test',
                phone_number: '+351210000000',
              },
            }),
          },
          { authorId: 'author', displayName, email: 'author@example.test' },
        ),
      ).rejects.toMatchObject({ code: 'shipping_address_review_required', status: 400 });

      expect(mockInserts).not.toHaveBeenCalled();
      expect(mockFetch).not.toHaveBeenCalled();
    },
  );

  it('reuses the same order ID after Admin loses a ticket response and charges once after retry', async () => {
    const request = {
      id: orderId,
      storyId,
      shippingId,
      requestedAt: new Date(),
      printingOptions: { directOrderId },
    };
    const staged = {
      status: 'awaiting_ticket',
      authorId: 'author',
      creditsSpent: 0,
      copies: 1,
      binding: 'paperback',
      shippingSnapshot: { addressId: shippingId },
    };
    const paid = { ...staged, status: 'pending', ticketId };
    const author = { authorId: 'author', displayName: 'Name', email: 'author@example.test' };
    const form = {
      storyId,
      shippingId,
      intentId,
      directOrderId,
      numberOfCopies: 1,
      printingOption: { serviceCode: 'printedSoftCover' as const },
    };
    mockStatements.push(
      [],
      [{ storyId, title: 'Story', chapterCount: 4 }],
      [
        {
          addressId: shippingId,
          country: 'PT',
          line1: 'Rua Nova',
          line2: '2.º esquerdo',
          city: 'Lisboa',
        },
      ],
      [{ id: 'provider', availableCountries: ['PT'] }],
      [],
      [request],
      [staged],
    );
    mockOrderNumberLookup.mockResolvedValueOnce([{ conflictingPrintRequestId: storyId }]);
    mockFetch.mockRejectedValueOnce(new Error('connection dropped after ticket creation'));
    await expect(startPrintCheckout(form, author)).rejects.toMatchObject({
      code: 'print_ticket_pending',
    });
    expect(mockInserts.mock.calls.flat()).not.toContain(creditLedger);
    expect(mockOrderNumberLookup).toHaveBeenCalledTimes(2);
    const requestInsert = mockValues.mock.calls.find(([table]) => table === printRequests)?.[1];
    expect(mockValues).toHaveBeenCalledWith(
      printFulfillments,
      expect.objectContaining({
        emailVariables: expect.objectContaining({
          OrderNumber: requestInsert.id.slice(0, 8).toUpperCase(),
        }),
      }),
    );

    mockStatements.push([{ request, fulfillment: staged }]);
    mockFetch.mockResolvedValueOnce(
      Response.json({ id: ticketId, metadata: { printRequestId: intentId } }),
    );
    await expect(startPrintCheckout(form, author)).rejects.toMatchObject({
      code: 'print_ticket_pending',
    });
    expect(mockInserts.mock.calls.flat()).not.toContain(creditLedger);

    mockStatements.push(
      [{ request, fulfillment: staged }],
      [staged],
      [{ id: directOrderId }],
      [paid],
    );
    mockFetch.mockResolvedValueOnce(
      Response.json({ id: ticketId, metadata: { printRequestId: orderId } }),
    );
    await expect(startPrintCheckout(form, author)).resolves.toMatchObject({ fulfillment: paid });
    expect(
      mockFetch.mock.calls.map(([url, options]) => ({
        endpoint: String(url),
        orderDetails: JSON.parse(options.body).orderDetails,
      })),
    ).toEqual(
      Array.from({ length: 3 }, () => ({
        endpoint: 'https://admin.test/api/tickets/paid-print',
        orderDetails: { fulfillmentVersion: 1, printRequestId: orderId },
      })),
    );
    expect(mockConsumeDirectOrder).toHaveBeenCalledTimes(1);

    mockStatements.push([{ request, fulfillment: paid }]);
    await expect(startPrintCheckout(form, author)).resolves.toMatchObject({ duplicate: true });
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(mockConsumeDirectOrder).toHaveBeenCalledTimes(1);
    expect(mockUpdates.mock.calls.flat()).not.toContain(authors);
  });

  it('populates missing author mobilePhone on reservation from recipient phone even if ticket creation fails, and does not repeat on retry', async () => {
    const request = {
      id: orderId,
      storyId,
      shippingId,
      requestedAt: new Date(),
      printingOptions: { directOrderId },
    };
    const recipient = {
      name: 'Name',
      email: 'author@example.test',
      phone_number: ' +351912345678 ',
    };
    const staged = {
      status: 'awaiting_ticket',
      authorId: 'author',
      creditsSpent: 0,
      copies: 1,
      binding: 'paperback',
      shippingSnapshot: {
        addressId: shippingId,
        buyerRecipient: { ...recipient, phone_number: '+351912345678' },
      },
    };
    const paid = { ...staged, status: 'pending', ticketId };
    const author = { authorId: 'author', displayName: 'Name', email: 'author@example.test' };
    const form = {
      storyId,
      shippingId,
      intentId,
      directOrderId,
      numberOfCopies: 1,
      printingOption: { serviceCode: 'printedSoftCover' as const },
      recipient: { ...recipient, phone_number: '+351912345678' },
    };
    mockStatements.push(
      [],
      [{ storyId, title: 'Story', chapterCount: 4 }],
      [{ addressId: shippingId, country: 'PT', line1: 'Rua 1', city: 'Lisboa' }],
      [{ id: 'provider', availableCountries: ['PT'] }],
      [],
      [request],
      [staged],
      undefined,
    );
    mockFetch.mockRejectedValueOnce(new Error('ticket timeout'));
    await expect(startPrintCheckout(form, author)).rejects.toMatchObject({
      code: 'print_ticket_pending',
    });
    expect(mockUpdateSet).toHaveBeenCalledWith(authors, { mobilePhone: '+351912345678' });
    expect(mockUpdates.mock.calls.flat().filter((table) => table === authors)).toHaveLength(1);

    // Retry reuses the reservation and does not re-run the authors update
    mockStatements.push(
      [{ request, fulfillment: staged }],
      [staged],
      [{ id: directOrderId }],
      [paid],
    );
    mockFetch.mockResolvedValueOnce(
      Response.json({ id: ticketId, metadata: { printRequestId: orderId } }),
    );
    await expect(startPrintCheckout(form, author)).resolves.toMatchObject({ fulfillment: paid });
    expect(mockUpdates.mock.calls.flat().filter((table) => table === authors)).toHaveLength(1);
  });

  it('populates missing author mobilePhone on reservation from shipping address phone when recipient is omitted', async () => {
    const request = {
      id: orderId,
      storyId,
      shippingId,
      requestedAt: new Date(),
      printingOptions: { directOrderId },
    };
    const staged = {
      status: 'awaiting_ticket',
      authorId: 'author',
      creditsSpent: 0,
      copies: 1,
      binding: 'paperback',
      shippingSnapshot: { addressId: shippingId },
    };
    const paid = { ...staged, status: 'pending', ticketId };
    const author = { authorId: 'author', displayName: 'Name', email: 'author@example.test' };
    const form = {
      storyId,
      shippingId,
      intentId,
      directOrderId,
      numberOfCopies: 1,
      printingOption: { serviceCode: 'printedSoftCover' as const },
    };
    mockStatements.push(
      [],
      [{ storyId, title: 'Story', chapterCount: 4 }],
      [
        {
          addressId: shippingId,
          country: 'PT',
          line1: 'Rua 1',
          city: 'Lisboa',
          phone: ' +351930000111 ',
        },
      ],
      [{ id: 'provider', availableCountries: ['PT'] }],
      [],
      [request],
      [staged],
      undefined,
      [staged],
      [{ id: directOrderId }],
      [paid],
    );
    mockFetch.mockResolvedValueOnce(
      Response.json({ id: ticketId, metadata: { printRequestId: orderId } }),
    );
    await expect(startPrintCheckout(form, author)).resolves.toMatchObject({ fulfillment: paid });
    expect(mockUpdateSet).toHaveBeenCalledWith(authors, { mobilePhone: '+351930000111' });
  });

  it('links exactly one staff copy while checkout is disabled and reuses the reservation after a lost ticket response', async () => {
    delete process.env.PREMIUM_SQUARE_PRINT_APPROVAL;
    const actor = 'operator@example.test';
    const shippingAddress = {
      name: 'Staff',
      street1: 'Example 1',
      city: 'Lisbon',
      postcode: '1000-001',
      country_code: 'PT',
      phone_number: '+351210000000',
      email: actor,
    };
    const input = { storyId, revision, shippingAddress };
    const request = {
      id: orderId,
      storyId,
      requestedAt: new Date(),
      printingOptions: { staffProofRevision: revision, requestedBy: actor },
    };
    const fulfillment = {
      authorId: squareStory.authorId,
      binding: 'hardcover',
      copies: 1,
      creditsSpent: 0,
      provider: 'manual',
    };
    mockStatements.push(
      [],
      [squareStory],
      [{ id: 'provider', availableCountries: ['PT'] }],
      [request],
      [fulfillment],
    );
    mockFetch.mockRejectedValueOnce(new Error('connection dropped after ticket creation'));
    await expect(createStaffPrintProof(input, actor)).rejects.toMatchObject({
      code: 'print_ticket_pending',
    });

    mockStatements.push([{ request, fulfillment }], undefined);
    mockFetch.mockResolvedValueOnce(
      Response.json({
        id: ticketId,
        metadata: { printRequestId: orderId, staffProofRevision: revision },
      }),
    );
    await expect(createStaffPrintProof(input, actor)).resolves.toEqual({ ticketId });

    mockStatements.push([{ request, fulfillment: { ...fulfillment, ticketId } }]);
    await expect(createStaffPrintProof(input, actor)).resolves.toEqual({ ticketId });
    expect(mockInserts.mock.calls.flat()).toEqual([printRequests, printFulfillments]);
    expect(mockValues).toHaveBeenCalledWith(
      printFulfillments,
      expect.objectContaining({ ...fulfillment, shippingSnapshot: shippingAddress }),
    );
    expect(mockFetch.mock.calls).toHaveLength(2);
    for (const [url, options] of mockFetch.mock.calls) {
      expect(String(url)).toBe('https://admin.test/api/tickets/staff-print');
      expect(JSON.parse(options.body)).toMatchObject({
        numberOfCopies: 1,
        orderDetails: { printRequestId: orderId, proofOnly: { revision, requestedBy: actor } },
      });
    }
  });

  it('recovers an Admin intent before consulting changed story, price or provider settings', async () => {
    const actor = 'operator@example.test';
    const input = {
      storyId,
      intentId,
      bookFormat: 'standard_a5' as const,
      binding: 'paperback' as const,
      copies: 2,
      orderKind: 'admin_order' as const,
      provider: 'manual' as const,
      shippingAddress: {
        name: 'Gift recipient',
        street1: 'Example 1',
        city: 'Lisbon',
        postcode: '1000-001',
        country_code: 'PT',
        phone_number: '+351210000000',
        email: 'gift@example.test',
      },
    };
    const insertedRequest = { id: orderId, storyId, requestedAt: new Date() };
    const fulfillment = {
      authorId: 'author',
      binding: 'paperback',
      copies: 2,
      status: 'awaiting_ticket',
      intentId,
    };
    mockStatements.push(
      [],
      [{ ...squareStory, features: {} }],
      [],
      [{ id: 'provider', availableCountries: ['PT'] }],
      [insertedRequest],
      [fulfillment],
    );
    mockFetch.mockRejectedValueOnce(new Error('Response lost'));
    await expect(createAdminPrintOrder(input, actor)).rejects.toMatchObject({
      code: 'print_ticket_pending',
    });
    const request = {
      ...insertedRequest,
      printingOptions: mockValues.mock.calls.find(([table]) => table === printRequests)?.[1]
        .printingOptions,
    };

    mockStatements.push([{ request, fulfillment }]);
    await expect(createAdminPrintOrder({ ...input, copies: 3 }, actor)).rejects.toMatchObject({
      code: 'print_intent_conflict',
      status: 409,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    mockStatements.push([{ request, fulfillment }], undefined);
    mockFetch.mockResolvedValueOnce(
      Response.json({ id: ticketId, metadata: { printRequestId: orderId } }),
    );
    await expect(recoverAdminPrintOrder(storyId, intentId, actor)).resolves.toEqual({
      ticketId,
      printRequestId: orderId,
    });
    expect(mockInserts.mock.calls.flat()).toEqual([printRequests, printFulfillments]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('offers the original proof across both Admin entry points without allocating another order', async () => {
    const actor = 'operator@example.test';
    const shippingAddress = {
      name: 'Staff',
      street1: 'Example 1',
      city: 'Lisbon',
      postcode: '1000-001',
      country_code: 'PT',
      phone_number: '+351210000000',
      email: actor,
    };
    const request = {
      id: orderId,
      storyId,
      printingOptions: { requestedBy: actor, staffProofRevision: revision },
    };
    const fulfillment = {
      ticketId,
      binding: 'hardcover',
      provider: 'manual',
      copies: 1,
      shippingSnapshot: shippingAddress,
    };
    mockStatements.push([], [{ request, fulfillment }]);
    await expect(
      createAdminPrintOrder(
        {
          storyId,
          revision,
          intentId,
          bookFormat: 'premium_square',
          binding: 'hardcover',
          copies: 1,
          orderKind: 'staff_proof',
          provider: 'lulu',
          shippingAddress,
        },
        actor,
      ),
    ).resolves.toMatchObject({
      status: 'possible_match',
      matches: [{ ticketId, printRequestId: orderId, purpose: 'staff_proof' }],
    });
    expect(mockInserts).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('recovers a completed customer checkout even when checkout and its inputs are unavailable', async () => {
    delete process.env.PRINT_PROOF_BUCKET;
    const request = { id: orderId, storyId };
    const fulfillment = { ticketId, status: 'pending' };
    mockStatements.push([{ request, fulfillment }]);
    await expect(recoverPrintCheckout({ storyId, intentId }, 'author')).resolves.toEqual({
      request,
      fulfillment,
      duplicate: true,
    });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });

  it('reconciles a linked legacy ticket from another tab without the original browser intent', async () => {
    const actor = 'operator@example.test';
    const request = {
      id: orderId,
      storyId,
      printingOptions: {
        adminPrintOrder: true,
        bookFormat: 'standard_a5',
        orderKind: 'admin_order',
        legacyTicketId: ticketId,
        requestedBy: actor,
      },
    };
    const fulfillment = {
      authorId: 'author',
      binding: 'paperback',
      copies: 1,
      status: 'awaiting_ticket',
      intentId,
    };
    mockStatements.push([{ request, fulfillment }], undefined);
    mockFetch.mockResolvedValueOnce(
      Response.json({ id: ticketId, metadata: { printRequestId: orderId } }),
    );
    await expect(recoverLegacyPrintOrderLink(orderId, ticketId, actor)).resolves.toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockInserts).not.toHaveBeenCalled();
  });

  it('offers a paid order with the same story for comparison without claiming the legacy ticket', async () => {
    const originalPaidTicket = 'bb3517fe-a406-493b-bda7-9cad123bd372';
    const paidOrder = {
      request: { id: orderId, storyId, printingOptions: {} },
      fulfillment: {
        ticketId: originalPaidTicket,
        copies: 2,
        shippingSnapshot: { country_code: 'PT' },
      },
    };
    mockStatements.push([], [paidOrder]);
    await expect(
      createAdminPrintOrder(
        {
          storyId,
          legacyTicketId: ticketId,
          bookFormat: 'standard_a5',
          binding: 'paperback',
          copies: 1,
          orderKind: 'admin_order',
          provider: 'manual',
          shippingAddress: {
            name: 'Different recipient',
            street1: 'Example 1',
            city: 'Lisbon',
            postcode: '1000-001',
            country_code: 'PT',
            phone_number: '+351210000000',
            email: 'other@example.test',
          },
        },
        'operator@example.test',
      ),
    ).resolves.toMatchObject({
      status: 'possible_match',
      matches: [{ ticketId: originalPaidTicket, printRequestId: orderId, purpose: 'paid' }],
    });
    expect(mockInserts).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('creates an admin A5 Lulu order for multiple copies and links legacyTicketId', async () => {
    process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
    process.env.LULU_HARDCOVER_POD_PACKAGE_ID = LULU_SKUS.hardcover;
    const actor = 'operator@example.test';
    const legacyTicketId = '7c3e4567-e89b-12d3-a456-426614174099';
    const shippingAddress = {
      name: 'Admin',
      street1: 'Example 1',
      city: 'Lisbon',
      postcode: '1000-001',
      country_code: 'PT',
      phone_number: '+351210000000',
      email: actor,
    };
    const request = {
      id: orderId,
      storyId,
      requestedAt: new Date(),
      printingOptions: {
        adminPrintOrder: true,
        orderKind: 'admin_order',
        bookFormat: 'standard_a5',
        requestedBy: actor,
        legacyTicketId,
      },
    };
    const fulfillment = {
      authorId: squareStory.authorId,
      binding: 'hardcover',
      copies: 3,
      creditsSpent: 0,
      provider: 'lulu',
    };
    mockStatements.push(
      [],
      [squareStory],
      [{ id: 'provider', availableCountries: ['PT'] }],
      [request],
      [fulfillment],
    );
    mockFetch.mockResolvedValueOnce(
      Response.json({
        id: legacyTicketId,
        metadata: { printRequestId: orderId },
      }),
    );

    await expect(
      createAdminPrintOrder(
        {
          storyId,
          bookFormat: 'standard_a5',
          binding: 'hardcover',
          copies: 3,
          orderKind: 'admin_order',
          provider: 'lulu',
          shippingAddress,
          legacyTicketId,
          confirmSeparateLegacyShipment: true,
        },
        actor,
      ),
    ).resolves.toEqual({ ticketId: legacyTicketId, printRequestId: orderId });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, options] = mockFetch.mock.calls[0];
    expect(String(url)).toBe('https://admin.test/api/tickets/admin-print');
    expect(JSON.parse(options.body)).toMatchObject({
      legacyTicketId,
      printFormat: 'hardcover',
      numberOfCopies: 3,
      orderDetails: {
        printRequestId: orderId,
        adminPrintOrder: true,
        orderKind: 'admin_order',
        bookFormat: 'standard_a5',
      },
    });
  });
});
