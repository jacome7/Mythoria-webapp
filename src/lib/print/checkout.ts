import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { luluConfigured, quoteLuluOrderOptions } from '@/lib/lulu/client';
import { fasterLuluShippingOffer } from '@/lib/lulu/shipping-service';
import { getEnvironmentConfig } from '@/config/environment';
import { PRINTED_FASTER_DELIVERY_SERVICE_CODE } from '@/constants/pricing';
import { and, asc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import {
  addresses,
  authorCreditBalances,
  authors,
  creditLedger,
  directOrders,
  pricing,
  printFulfillments,
  printFulfillmentSettings,
  printProviders,
  printRequests,
  stories,
} from '@/db/schema';
import { normalizeLocale } from '@/utils/locale-utils';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';
import {
  consumeDirectOrder,
  DirectPaymentError,
  isDirectPaymentsEnabled,
} from '@/lib/direct-payments';
import { DIRECT_PRINT_GROUND_CENTS } from '@/lib/direct-payments/catalog';
import { hasOpenDirectRefund } from '@/lib/direct-payments/orders';
import { allocatePrintRequestId, printOrderNumber } from './order-number';
import {
  deliveryPrioritySchema,
  luluPackageConfigured,
  luluPackageId,
  PrintError,
  printReceiptPolicySchema,
  readDirectPrintOrderId,
  readPrintDeliveryPriority,
  shippingSchema,
  validateLuluShipping,
} from './contracts';
import { readDirectPrintCheckout } from './direct-checkout';
import {
  approvedSquareSupplier,
  getPublishedSquareEdition,
  getSquareLuluCustomerCountries,
  readSquareEdition,
  squarePrintApproved,
} from './premium-edition';

export const printDeliveryOptionsSchema = z.object({
  storyId: z.string().uuid(),
  shippingId: z.string().uuid(),
  printingOption: z.object({
    serviceCode: z.enum(['printedSoftCover', 'printedHardCover']),
    editionRevision: z.uuid().optional(),
  }),
  numberOfCopies: z.number().int().min(1).max(10).default(1),
  recipientSource: z.enum(['purchaser', 'someone_else']).optional(),
  recipient: z
    .object({
      name: z.string().trim().min(1).max(120),
      email: z.string().trim().email().max(255),
      phone_number: z.string().trim().max(30),
      recipient_tax_id: z.string().trim().max(40).optional(),
    })
    .optional(),
});

export const checkoutSchema = printDeliveryOptionsSchema.extend({
  intentId: z.string().uuid(),
  totalCost: z.number().int().positive().optional(),
  directOrderId: z.uuid().optional(),
  deliveryPriority: deliveryPrioritySchema.optional(),
  analyticsContext: z.unknown().optional(),
});

type PrintDeliveryOptions = z.infer<typeof printDeliveryOptionsSchema>;
type CheckoutAuthor = {
  authorId: string;
  email: string;
  displayName: string;
  mobilePhone?: string | null;
  preferredLocale?: string | null;
};

function purchasableStory(storyId: string, authorId: string) {
  return and(
    eq(stories.storyId, storyId),
    eq(stories.status, 'published'),
    or(eq(stories.isPublic, true), eq(stories.authorId, authorId)),
  );
}

const squarePriceLines = ['shippingCost', 'extraBookCopy'] as const;

function squareLuluPilotCountries(maxEurPerCopy: number) {
  return maxEurPerCopy > 0 ? getSquareLuluCustomerCountries() : [];
}

function servesPrintCountry(provider: { availableCountries: unknown }, country: string) {
  return (
    Array.isArray(provider.availableCountries) && provider.availableCountries.includes(country)
  );
}

function squareCheckoutMode(defaultProvider: string | undefined, maxEurPerCopy: number) {
  if (defaultProvider === 'lulu') {
    const supplier = approvedSquareSupplier();
    return supplier && maxEurPerCopy > 0 ? { supplier } : null;
  }
  const luluEnvironment = process.env.LULU_PRINT_ENVIRONMENT;
  const matchingLuluApproval =
    (luluEnvironment === 'sandbox' || luluEnvironment === 'production') &&
    squarePrintApproved(luluEnvironment);
  return squarePrintApproved('manual') || matchingLuluApproval ? { supplier: null } : null;
}

export async function getPurchasableSquareSupplier(
  settings?: Awaited<ReturnType<typeof getPrintSettings>>,
) {
  const { hardcoverCredits, maxEurPerCopy, defaultProvider } =
    settings ?? (await getPrintSettings());
  const mode = squareCheckoutMode(defaultProvider, maxEurPerCopy);
  if (!mode || hardcoverCredits === null) return null;
  if (isDirectPaymentsEnabled()) return mode;
  const feeLines = await db
    .select({ serviceCode: pricing.serviceCode })
    .from(pricing)
    .where(
      and(
        eq(pricing.isActive, true),
        inArray(pricing.serviceCode, squarePriceLines),
        gte(pricing.credits, 0),
      ),
    );
  return feeLines.length === squarePriceLines.length ? mode : null;
}

export async function getPublicPrintOptions(selection?: { storyId: string; authorId: string }) {
  const settings = await getPrintSettings();
  const { defaultProvider, hardcoverCredits, fasterDeliveryCredits } = settings;
  const review = {
    proofReviewHours: settings.proofReviewHours,
    automaticLuluRelease: settings.automaticLuluRelease,
  };
  if (selection) {
    const [story] = await db
      .select({ storyId: stories.storyId, authorId: stories.authorId, features: stories.features })
      .from(stories)
      .where(purchasableStory(selection.storyId, selection.authorId));
    if (!story)
      throw new PrintError('story_unavailable', 'The published story is unavailable.', 404);
    if (hasPremiumBookMarker(story.features)) {
      const mode = await getPurchasableSquareSupplier(settings);
      const squareEditionRevision = mode
        ? (await getPublishedSquareEdition(story, mode.supplier))?.edition.premiumBook.revision
        : undefined;
      const pilotCountries = squareEditionRevision
        ? squareLuluPilotCountries(settings.maxEurPerCopy)
        : [];
      const activeProviders = pilotCountries.length
        ? await db
            .select({ availableCountries: printProviders.availableCountries })
            .from(printProviders)
            .where(eq(printProviders.isActive, true))
        : [];
      const squareLuluCustomerCountries = pilotCountries.filter((country) =>
        activeProviders.some((provider) => servesPrintCountry(provider, country)),
      );
      return {
        ...review,
        paperbackAvailable: false,
        hardcoverAvailable: Boolean(squareEditionRevision),
        luluDefault: defaultProvider === 'lulu',
        squareEditionRevision,
        squareLuluCustomerCountries,
        fasterDeliveryCredits: squareLuluCustomerCountries.length ? fasterDeliveryCredits : null,
      };
    }
  }
  return {
    ...review,
    paperbackAvailable: true,
    luluDefault: defaultProvider === 'lulu',
    fasterDeliveryCredits,
    hardcoverAvailable:
      defaultProvider === 'lulu' && hardcoverCredits !== null && luluPackageConfigured('hardcover'),
  };
}

const settingsId = 'global';

export async function getPrintSettings(reader: Pick<typeof db, 'select'> = db) {
  const [row] = await reader
    .select()
    .from(printFulfillmentSettings)
    .where(eq(printFulfillmentSettings.id, settingsId));
  const rates = await reader
    .select({
      serviceCode: pricing.serviceCode,
      credits: pricing.credits,
      active: pricing.isActive,
    })
    .from(pricing)
    .where(
      and(
        inArray(pricing.serviceCode, ['printedHardCover', PRINTED_FASTER_DELIVERY_SERVICE_CODE]),
        gte(pricing.credits, 1),
      ),
    );
  const hardcover = rates.find((rate) => rate.serviceCode === 'printedHardCover');
  const fasterDelivery = rates.find(
    (rate) => rate.serviceCode === PRINTED_FASTER_DELIVERY_SERVICE_CODE,
  );
  const luluDefault = row?.defaultProvider === 'lulu';
  const maxEurPerCopy = Number(row?.maxEurPerCopy ?? 0);
  return {
    hardcoverCredits: hardcover?.active ? hardcover.credits : null,
    savedHardcoverCredits: hardcover?.credits ?? null,
    fasterDeliveryCredits:
      luluDefault && maxEurPerCopy > 0 && luluConfigured() && fasterDelivery?.active
        ? fasterDelivery.credits
        : null,
    defaultProvider: luluDefault ? ('lulu' as const) : ('none' as const),
    maxEurPerCopy,
    proofReviewHours: row?.proofReviewHours ?? 24,
    automaticPartnerRelease: row?.automaticPartnerRelease === true,
    automaticLuluRelease: row?.defaultProvider === 'lulu' && row.automaticLuluRelease === true,
  };
}

export async function setPrintSettings(
  config: {
    defaultProvider: 'none' | 'lulu';
    maxEurPerCopy: number;
    hardcoverCredits?: number | null;
    proofReviewHours?: number;
    automaticLuluRelease?: boolean;
    automaticPartnerRelease?: boolean;
    inboxVerified?: boolean;
  },
  actor: string,
) {
  if (
    config.defaultProvider === 'lulu' &&
    (!luluConfigured() || config.maxEurPerCopy <= 0 || !luluPackageConfigured('paperback'))
  ) {
    throw new PrintError(
      'lulu_not_configured',
      'Set the Lulu credentials, contact email, paperback product and positive per-copy ceiling before selecting Lulu.',
    );
  }
  if (config.automaticPartnerRelease && !config.inboxVerified)
    throw new PrintError(
      'inbox_verification_required',
      'Verify support inbox processing before enabling automatic printer email.',
    );
  if (config.defaultProvider === 'lulu' && config.hardcoverCredits) luluPackageId('hardcover');
  const values = {
    defaultProvider: config.defaultProvider,
    maxEurPerCopy: config.maxEurPerCopy.toFixed(2),
    proofReviewHours: config.proofReviewHours,
    automaticPartnerRelease: config.automaticPartnerRelease,
    updatedBy: actor,
    updatedAt: new Date(),
  };
  return db.transaction(async (tx) => {
    const automatic = config.defaultProvider === 'lulu' ? config.automaticLuluRelease : false;
    await tx
      .insert(printFulfillmentSettings)
      .values({ id: settingsId, ...values, automaticLuluRelease: automatic ?? true })
      .onConflictDoUpdate({
        target: printFulfillmentSettings.id,
        set: {
          ...values,
          automaticLuluRelease:
            automatic ??
            sql`case when ${printFulfillmentSettings.defaultProvider} = 'lulu'
                then ${printFulfillmentSettings.automaticLuluRelease} else true end`,
        },
      });
    if (config.hardcoverCredits === null) {
      await tx
        .update(pricing)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(pricing.serviceCode, 'printedHardCover'));
    } else if (config.hardcoverCredits !== undefined) {
      const hardcover = { credits: config.hardcoverCredits, isActive: true, updatedAt: new Date() };
      await tx
        .insert(pricing)
        .values({ serviceCode: 'printedHardCover', ...hardcover })
        .onConflictDoUpdate({ target: pricing.serviceCode, set: hardcover });
    }
    return getPrintSettings(tx);
  });
}

function normalizeAddressName(value: string) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function readPaidCheckoutIntent(
  reader: Pick<typeof db, 'select'>,
  authorId: string,
  intentId: string,
) {
  return reader
    .select({ fulfillment: printFulfillments, request: printRequests })
    .from(printFulfillments)
    .innerJoin(printRequests, eq(printRequests.id, printFulfillments.printRequestId))
    .where(
      and(
        eq(printFulfillments.authorId, authorId),
        eq(printFulfillments.intentId, intentId),
        sql`${printRequests.printingOptions}->>'staffProofRevision' is null`,
        sql`${printRequests.printingOptions}->>'adminPrintOrder' is null`,
      ),
    );
}

async function getCheckoutContext(
  input: PrintDeliveryOptions,
  author: CheckoutAuthor,
  reader: Pick<typeof db, 'select'>,
  lockStory = false,
) {
  requirePrintReady();
  const matchingStory = reader
    .select()
    .from(stories)
    .where(purchasableStory(input.storyId, author.authorId));
  const [story] = await (lockStory ? matchingStory.for('share') : matchingStory);
  if (!story) throw new PrintError('story_unavailable', 'The published story is unavailable.', 404);
  const [address] = await reader
    .select()
    .from(addresses)
    .where(and(eq(addresses.addressId, input.shippingId), eq(addresses.authorId, author.authorId)));
  if (!address)
    throw new PrintError('address_unavailable', 'The shipping address is unavailable.', 404);
  const street = normalizeAddressName(address.line1);
  if (
    address.line2?.trim() &&
    street &&
    [input.recipient?.name, author.displayName].some(
      (name) => name && normalizeAddressName(name) === street,
    )
  ) {
    throw new PrintError(
      'shipping_address_review_required',
      'Enter the street and house number on the first address line.',
      400,
    );
  }
  const country = address.country.toUpperCase();
  const availableProviders = await reader
    .select()
    .from(printProviders)
    .where(eq(printProviders.isActive, true))
    .orderBy(asc(printProviders.createdAt), asc(printProviders.id));
  const provider = availableProviders.find((candidate) => servesPrintCountry(candidate, country));
  if (!provider)
    throw new PrintError('country_unsupported', 'Printing is unavailable for this country.', 404);
  const serviceCode = input.printingOption.serviceCode;
  const binding = serviceCode === 'printedHardCover' ? 'hardcover' : 'paperback';
  const [setting] = await reader
    .select()
    .from(printFulfillmentSettings)
    .where(eq(printFulfillmentSettings.id, settingsId));
  const wantsSquare = hasPremiumBookMarker(story.features);
  const squareMode = wantsSquare
    ? squareCheckoutMode(setting?.defaultProvider, Number(setting?.maxEurPerCopy ?? 0))
    : null;
  if (wantsSquare && (!squareMode || binding !== 'hardcover')) {
    throw new PrintError(
      'square_print_unavailable',
      'Square hardcover printing is unavailable.',
      400,
    );
  }
  const premiumEdition =
    squareMode && (await getPublishedSquareEdition(story, squareMode.supplier))?.edition;
  if (
    (wantsSquare && !premiumEdition) ||
    premiumEdition?.premiumBook.revision !== input.printingOption.editionRevision
  ) {
    throw new PrintError(
      'print_edition_changed',
      'Refresh the checkout to confirm the current print edition.',
    );
  }
  const providerMode = setting?.defaultProvider === 'lulu' ? 'lulu' : 'manual';
  const squareLuluEligible = Boolean(
    premiumEdition &&
    squareLuluPilotCountries(Number(setting?.maxEurPerCopy ?? 0)).includes(country),
  );
  if (premiumEdition && providerMode === 'lulu' && !squareLuluEligible) {
    throw new PrintError(
      'square_lulu_country_unavailable',
      'Square hardcover shipping is unavailable for this destination.',
      400,
    );
  }
  if (!premiumEdition && binding === 'hardcover' && providerMode !== 'lulu') {
    throw new PrintError('hardcover_unavailable', 'Hardcover printing is unavailable.', 400);
  }
  if (providerMode === 'lulu') {
    if (!premiumEdition) luluPackageId(binding);
    if (!luluConfigured())
      throw new PrintError(
        'lulu_not_configured',
        'Print checkout is temporarily unavailable.',
        503,
      );
  }
  return {
    story,
    address,
    provider,
    setting,
    binding,
    premiumEdition,
    providerMode,
    squareLuluEligible,
    country,
  } as const;
}

type CheckoutContext = Awaited<ReturnType<typeof getCheckoutContext>>;

function getCheckoutShipping(
  input: PrintDeliveryOptions,
  author: CheckoutAuthor,
  { address, country, providerMode, squareLuluEligible }: CheckoutContext,
) {
  const shipping = shippingSchema.parse({
    name: input.recipient?.name ?? author.displayName,
    street1: address.line1,
    street2: address.line2 ?? undefined,
    city: address.city,
    postcode: address.postalCode ?? '',
    country_code: country,
    state_code: address.stateRegion ?? undefined,
    phone_number: input.recipient?.phone_number ?? address.phone ?? author.mobilePhone ?? '',
    email: input.recipient?.email ?? author.email,
    recipient_tax_id: input.recipient?.recipient_tax_id || undefined,
  });
  if (providerMode === 'lulu' || squareLuluEligible) {
    if (!input.recipient)
      throw new PrintError(
        'shipping_details_required',
        'Complete the required shipping details.',
        400,
      );
    validateLuluShipping(shipping);
  }
  return shipping;
}

function fasterDeliveryUnavailable() {
  return new PrintError(
    'faster_delivery_unavailable',
    'Faster delivery is unavailable for this order. Review your delivery choice.',
  );
}

async function checkFasterDelivery(
  context: CheckoutContext,
  shipping: ReturnType<typeof getCheckoutShipping>,
  numberOfCopies: number,
) {
  const { binding, premiumEdition, providerMode, setting, story } = context;
  const maxEurPerCopy = Number(setting?.maxEurPerCopy ?? 0);
  if (providerMode !== 'lulu' || maxEurPerCopy <= 0) return false;
  const podPackageId = premiumEdition?.podPackageId ?? luluPackageId(binding);
  // Use the print renderer's preliminary A5 estimate until the final PDF page count is known.
  const pageCount =
    premiumEdition?.pageCount ??
    Math.min(800, Math.max(binding === 'hardcover' ? 24 : 32, story.chapterCount * 4 + 8));
  // Lulu requires a phone number for cost calculations even before a job is created.
  const { street1, street2, city, postcode, state_code, country_code, phone_number } =
    validateLuluShipping(shipping);
  const quote = await quoteLuluOrderOptions({
    podPackageId,
    pageCount,
    copies: numberOfCopies,
    shippingAddress: { street1, street2, city, postcode, state_code, country_code, phone_number },
  }).catch(() => undefined);
  const faster = quote && fasterLuluShippingOffer(quote.cheapest, quote.options);
  return Boolean(
    faster && Math.round(faster.totalEur * 100) <= Math.round(maxEurPerCopy * 100) * numberOfCopies,
  );
}

// No money is held before validating ownership, binding, revision, address and the selected service.
// The final reservation repeats this check because the selection can change while at Stripe.
export async function validateDirectPrintSelection(
  raw: unknown,
  author: CheckoutAuthor,
  storyId: string | undefined,
  options: unknown,
) {
  const selection = printDeliveryOptionsSchema
    .extend({ deliveryPriority: deliveryPrioritySchema.default('normal') })
    .parse(raw);
  const context = await getCheckoutContext(selection, author, db);
  const shipping = getCheckoutShipping(selection, author, context);
  const picked = z
    .object({ format: z.string(), copies: z.number(), delivery: z.string() })
    .parse(options);
  const format = context.premiumEdition
    ? 'square'
    : context.binding === 'hardcover'
      ? 'hardcover'
      : 'softcover';
  const ground = selection.deliveryPriority === 'faster';
  if (
    storyId !== selection.storyId ||
    picked.format !== format ||
    picked.copies !== selection.numberOfCopies ||
    picked.delivery !== (ground ? 'ground' : 'mail')
  )
    throw new DirectPaymentError('print_selection_changed');
  if (
    ground &&
    (!(await getPrintSettings()).fasterDeliveryCredits ||
      !(await checkFasterDelivery(context, shipping, selection.numberOfCopies)))
  )
    throw new DirectPaymentError('delivery_unavailable');
  return { country: context.country, providerMode: context.providerMode };
}

export async function getCheckoutDeliveryOptions(
  input: PrintDeliveryOptions,
  author: CheckoutAuthor,
) {
  const settings = await getPrintSettings();
  if (!settings.fasterDeliveryCredits) return { fasterDeliveryCredits: null };
  const context = await getCheckoutContext(input, author, db);
  const shipping = getCheckoutShipping(input, author, context);
  const available = await checkFasterDelivery(context, shipping, input.numberOfCopies);
  return { fasterDeliveryCredits: available ? settings.fasterDeliveryCredits : null };
}

async function reservePrintCheckout(input: z.infer<typeof checkoutSchema>, author: CheckoutAuthor) {
  return db.transaction(async (tx) => {
    const deliveryPriority = input.deliveryPriority ?? 'normal';
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${author.authorId}))`);
    const [previous] = await readPaidCheckoutIntent(tx, author.authorId, input.intentId);
    if (previous) {
      const edition = readSquareEdition(previous.request.printingOptions);
      const previousDirectOrderId = readDirectPrintOrderId(previous.request.printingOptions);
      if (
        previous.request.storyId !== input.storyId ||
        (previous.fulfillment.shippingSnapshot as { addressId?: string }).addressId !==
          input.shippingId ||
        !isDeepStrictEqual(
          (previous.fulfillment.shippingSnapshot as { buyerRecipient?: unknown }).buyerRecipient ??
            null,
          input.recipient ?? null,
        ) ||
        (previous.request.printingOptions as { buyerRecipientSource?: string } | null | undefined)
          ?.buyerRecipientSource !== input.recipientSource ||
        previous.fulfillment.copies !== input.numberOfCopies ||
        previousDirectOrderId !== input.directOrderId ||
        (!previousDirectOrderId && previous.fulfillment.creditsSpent !== input.totalCost) ||
        readPrintDeliveryPriority(previous.request.printingOptions).deliveryPriority !==
          deliveryPriority ||
        (edition
          ? ((previous.request.printingOptions as { originalEditionRevision?: string })
              .originalEditionRevision ?? edition.premiumBook.revision)
          : undefined) !== input.printingOption.editionRevision ||
        previous.fulfillment.binding !==
          (input.printingOption.serviceCode === 'printedHardCover' ? 'hardcover' : 'paperback')
      ) {
        throw new PrintError(
          'print_intent_conflict',
          'This order reference already belongs to a different request.',
        );
      }
      return { ...previous, duplicate: true };
    }
    const direct = isDirectPaymentsEnabled() || Boolean(input.directOrderId);
    if (direct && !input.directOrderId) throw new DirectPaymentError('payment_required', 402);
    const context = await getCheckoutContext(input, author, tx, true);
    const { story, address, provider, setting, binding, premiumEdition, providerMode, country } =
      context;
    const serviceCode = input.printingOption.serviceCode;
    if (deliveryPriority === 'faster' && providerMode !== 'lulu') throw fasterDeliveryUnavailable();
    const services = await tx
      .select()
      .from(pricing)
      .where(
        and(
          eq(pricing.isActive, true),
          inArray(pricing.serviceCode, [
            serviceCode,
            'extraBookCopy',
            'extraChapterCost',
            'shippingCost',
            ...(deliveryPriority === 'faster' ? [PRINTED_FASTER_DELIVERY_SERVICE_CODE] : []),
          ]),
        ),
      );
    const costs = new Map(services.map((service) => [service.serviceCode, service.credits]));
    const base = costs.get(serviceCode);
    if (
      (!direct && (!base || base < 0)) ||
      (!direct && premiumEdition && squarePriceLines.some((line) => (costs.get(line) ?? -1) < 0))
    )
      throw new PrintError('printing_option_unavailable', 'This print option is unavailable.', 400);
    const fasterDeliveryCredits =
      deliveryPriority === 'faster' ? (costs.get(PRINTED_FASTER_DELIVERY_SERVICE_CODE) ?? 0) : 0;
    if (deliveryPriority === 'faster' && fasterDeliveryCredits <= 0)
      throw fasterDeliveryUnavailable();
    const extraChapters = premiumEdition ? 0 : Math.max(0, story.chapterCount - 4);
    const totalCost = direct
      ? 0
      : (base ?? 0) +
        (costs.get('extraBookCopy') ?? 0) * (input.numberOfCopies - 1) +
        (costs.get('extraChapterCost') ?? 0) * extraChapters * input.numberOfCopies +
        (costs.get('shippingCost') ?? 0) +
        fasterDeliveryCredits;
    if (!direct && totalCost !== input.totalCost)
      throw new PrintError(
        'pricing_changed',
        'Print pricing changed. Refresh the checkout and confirm the new price.',
      );
    const shipping = getCheckoutShipping(input, author, context);
    if (
      deliveryPriority === 'faster' &&
      !(await checkFasterDelivery(context, shipping, input.numberOfCopies))
    ) {
      throw fasterDeliveryUnavailable();
    }
    if (!direct) {
      const [balance] = await tx
        .select({ credits: authorCreditBalances.totalCredits })
        .from(authorCreditBalances)
        .where(
          and(
            eq(authorCreditBalances.authorId, author.authorId),
            gte(authorCreditBalances.totalCredits, totalCost),
          ),
        );
      if (!balance) throw new PrintError('insufficient_credits', 'Insufficient credits.', 402);
    }
    const orderId = await allocatePrintRequestId(tx);
    const payment = input.directOrderId
      ? await consumeDirectOrder(
          {
            authorId: author.authorId,
            orderId: input.directOrderId,
            product: 'print',
            targetId: story.storyId,
            actionId: orderId,
            options: {
              format: premiumEdition
                ? 'square'
                : binding === 'hardcover'
                  ? 'hardcover'
                  : 'softcover',
              copies: input.numberOfCopies,
              delivery: deliveryPriority === 'faster' ? 'ground' : 'mail',
            },
          },
          tx,
        )
      : null;
    const [request] = await tx
      .insert(printRequests)
      .values({
        id: orderId,
        authorId: author.authorId,
        storyId: story.storyId,
        pdfUrl: '',
        printProviderId: provider.id,
        shippingId: address.addressId,
        printingOptions: {
          receiptPolicy: {
            provider: providerMode,
            automaticFulfillment: providerMode === 'lulu' && setting?.automaticLuluRelease === true,
            proofReviewHours: setting?.proofReviewHours ?? 24,
          },
          serviceCode,
          deliveryPriority,
          fasterDeliveryCredits: direct ? 0 : fasterDeliveryCredits,
          credits: direct ? 0 : base,
          chapterCount: story.chapterCount,
          totalCost,
          extraChapters,
          numberOfCopies: input.numberOfCopies,
          ...(payment && {
            directOrderId: payment.id,
            fasterDeliveryCents: deliveryPriority === 'faster' ? DIRECT_PRINT_GROUND_CENTS : 0,
          }),
          ...(input.recipientSource ? { buyerRecipientSource: input.recipientSource } : {}),
          ...(premiumEdition
            ? { premiumEdition, originalEditionRevision: premiumEdition.premiumBook.revision }
            : {}),
        },
      })
      .returning();
    const [fulfillment] = await tx
      .insert(printFulfillments)
      .values({
        printRequestId: orderId,
        authorId: author.authorId,
        intentId: input.intentId,
        provider: providerMode,
        status: 'awaiting_ticket',
        runId: randomUUID(),
        binding,
        copies: input.numberOfCopies,
        creditsSpent: totalCost,
        shippingSnapshot: {
          ...shipping,
          addressId: address.addressId,
          buyerRecipient: input.recipient,
        },
        updatedAt: new Date(),
        emailVariables: {
          name: author.displayName,
          email: author.email,
          OrderNumber: printOrderNumber(orderId),
          OrderDate: request.requestedAt.toISOString().slice(0, 10),
          CreditCost: totalCost,
          ...(payment && { PaidAmountCents: payment.priceCents }),
          numberOfCopies: input.numberOfCopies,
          storyTitle: story.title,
          CoverImageURL: story.featureImageUri ?? '',
          line1: address.line1,
          line2: address.line2 ?? '',
          city: address.city,
          stateRegion: address.stateRegion ?? '',
          postalCode: shipping.postcode,
          country,
          phone: shipping.phone_number,
          listenURL: `https://mythoria.pt/stories/listen/${story.storyId}`,
          contactURL: 'https://mythoria.pt/contactUs',
          language: normalizeLocale(author.preferredLocale ?? undefined),
        },
      })
      .returning();
    const candidatePhone = shipping.phone_number.trim();
    if (candidatePhone && input.recipientSource !== 'someone_else') {
      await tx
        .update(authors)
        .set({ mobilePhone: candidatePhone })
        .where(
          and(
            eq(authors.authorId, author.authorId),
            or(isNull(authors.mobilePhone), sql`btrim(${authors.mobilePhone}) = ''`),
          ),
        );
    }
    return { request, fulfillment, duplicate: false };
  });
}

type CheckoutOrder = Awaited<ReturnType<typeof reservePrintCheckout>>;

export async function createOrderTicket(
  order: Pick<CheckoutOrder, 'request' | 'fulfillment'>,
  proofOnly?: { revision: string; requestedBy: string },
) {
  try {
    const config = getEnvironmentConfig();
    const endpoint = proofOnly ? '/api/tickets/staff-print' : '/api/tickets/paid-print';
    const response = await fetch(new URL(endpoint, config.admin.apiUrl), {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-api-key': config.admin.apiKey },
      body: JSON.stringify({
        category: 'print_request',
        userId: order.fulfillment.authorId,
        storyId: order.request.storyId,
        shippingAddress: order.request.shippingId ? { addressId: order.request.shippingId } : null,
        printFormat: order.fulfillment.binding,
        numberOfCopies: order.fulfillment.copies,
        orderDetails: { fulfillmentVersion: 1, printRequestId: order.request.id, proofOnly },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.ok) {
      const ticket = z
        .object({
          id: z.string().uuid(),
          metadata: z.object({
            printRequestId: z.string().uuid(),
            staffProofRevision: z.uuid().optional(),
          }),
        })
        .parse(await response.json());
      if (
        ticket.metadata.printRequestId === order.request.id &&
        ticket.metadata.staffProofRevision === proofOnly?.revision
      )
        return ticket.id;
    }
  } catch {
    // The Admin ticket endpoint reconciles lost responses by printRequestId.
  }
  throw new PrintError(
    'print_ticket_pending',
    'The order could not be confirmed. Please retry to check its status.',
    503,
  );
}

export async function startPrintCheckout(
  input: Parameters<typeof reservePrintCheckout>[0],
  author: Parameters<typeof reservePrintCheckout>[1],
) {
  return confirmPrintCheckout(await reservePrintCheckout(input, author), author.authorId);
}

export async function recoverPrintCheckout(
  input: { storyId: string; intentId: string } | { directOrderId: string },
  authorId: string,
) {
  const [order] = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${authorId}))`);
    if ('directOrderId' in input) {
      const saved = await readDirectPrintCheckout(tx, authorId, input.directOrderId);
      if (
        saved[0]?.fulfillment.status === 'awaiting_ticket' &&
        (await hasOpenDirectRefund(tx, input.directOrderId))
      ) {
        throw new PrintError('print_refund_pending', 'A refund is in progress.', 409);
      }
      return saved;
    }
    return readPaidCheckoutIntent(tx, authorId, input.intentId);
  });
  if (
    !order ||
    ('storyId' in input && order.request.storyId !== input.storyId) ||
    ('directOrderId' in input && order.fulfillment.status === 'cancelled')
  ) {
    throw new PrintError(
      'print_intent_not_found',
      'No order has been recorded for this attempt.',
      404,
    );
  }
  const confirmed = await confirmPrintCheckout({ ...order, duplicate: true }, authorId);
  if (
    'directOrderId' in input &&
    (!confirmed.fulfillment.ticketId || confirmed.fulfillment.status === 'cancelled')
  ) {
    throw new PrintError('print_intent_not_found', 'The print order is unavailable.', 404);
  }
  return confirmed;
}

async function confirmPrintCheckout(order: CheckoutOrder, authorId: string) {
  if (order.fulfillment.status !== 'awaiting_ticket') return order;
  const ticketId = await createOrderTicket(order);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${authorId}))`);
    const [current] = await tx
      .select()
      .from(printFulfillments)
      .where(eq(printFulfillments.printRequestId, order.request.id));
    if (!current)
      throw new PrintError('order_unavailable', 'The print order could not be confirmed.', 503);
    if (current.status !== 'awaiting_ticket')
      return { ...order, fulfillment: current, duplicate: true };
    const directOrderId = readDirectPrintOrderId(order.request.printingOptions);
    if (directOrderId) {
      const [payment] = await tx
        .select({ id: directOrders.id })
        .from(directOrders)
        .where(
          and(
            eq(directOrders.id, directOrderId),
            eq(directOrders.authorId, authorId),
            eq(directOrders.actionId, order.request.id),
            eq(directOrders.status, 'consumed'),
          ),
        )
        .for('share');
      if (!payment || (await hasOpenDirectRefund(tx, payment.id))) {
        throw new DirectPaymentError('payment_required', 402);
      }
    } else {
      const [balance] = await tx
        .update(authorCreditBalances)
        .set({
          totalCredits: sql`${authorCreditBalances.totalCredits} - ${current.creditsSpent}`,
          lastUpdated: new Date(),
        })
        .where(
          and(
            eq(authorCreditBalances.authorId, authorId),
            gte(authorCreditBalances.totalCredits, current.creditsSpent),
          ),
        )
        .returning();
      if (!balance) {
        throw new PrintError(
          'print_reserved_insufficient_credits',
          'Add credits to confirm this order.',
          402,
        );
      }
      await tx.insert(creditLedger).values({
        authorId: authorId,
        amount: -current.creditsSpent,
        creditEventType: 'printOrder',
        storyId: order.request.storyId,
        idempotencyKey: `print_order:${order.request.id}`,
      });
    }
    const [fulfillment] = await tx
      .update(printFulfillments)
      .set({
        ticketId,
        status: 'pending',
        updatedAt: new Date(),
        receiptNextAttemptAt: z
          .object({ receiptPolicy: printReceiptPolicySchema })
          .safeParse(order.request.printingOptions).success
          ? new Date()
          : null,
      })
      .where(
        and(
          eq(printFulfillments.printRequestId, order.request.id),
          eq(printFulfillments.status, 'awaiting_ticket'),
        ),
      )
      .returning();
    if (!fulfillment)
      throw new PrintError('order_unavailable', 'The print order could not be confirmed.', 503);
    return { ...order, fulfillment, duplicate: false };
  });
}

function requirePrintReady() {
  const config = getEnvironmentConfig();
  if (
    !process.env.PRINT_PROOF_BUCKET?.trim() ||
    !process.env.PRINT_INTERNAL_AUDIENCE?.trim() ||
    !process.env.PRINT_ADMIN_SERVICE_ACCOUNT?.trim() ||
    !process.env.PRINT_SCHEDULER_SERVICE_ACCOUNT?.trim() ||
    !config.admin.apiKey ||
    !config.storyGeneration.apiKey ||
    !config.notification.apiKey
  ) {
    throw new PrintError(
      'print_checkout_unavailable',
      'Print checkout is temporarily unavailable.',
      503,
    );
  }
}
