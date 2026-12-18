import { z } from 'zod';
import { CHRISTMAS_DELIVERY_BY } from '@/lib/christmas-gifts';
import { LULU_SKUS } from '@/lib/lulu/products';
import {
  luluAddressIssue,
  luluContactIssue,
  luluShippingIssueMessages,
  normalizeShippingSubdivision,
} from './lulu-shipping';

export const providerSchema = z.enum(['manual', 'lulu']);
export const bindingSchema = z.enum(['paperback', 'hardcover']);
export const urgentPrinterReason = z.string().trim().min(10).max(500);
export const deliveryPrioritySchema = z.enum(['normal', 'faster']);
export type PrintDeliveryPriority = z.infer<typeof deliveryPrioritySchema>;

export function readChristmasDeliveryBy(options: unknown) {
  return z.object({ christmasDeliveryBy: z.literal(CHRISTMAS_DELIVERY_BY) }).safeParse(options).data
    ?.christmasDeliveryBy;
}

export function readDirectPrintOrderId(options: unknown) {
  return z.object({ directOrderId: z.uuid() }).safeParse(options).data?.directOrderId;
}

const deliverySelectionSchema = z.object({
  deliveryPriority: deliveryPrioritySchema.optional().catch(undefined),
  fasterDeliveryCredits: z.number().int().positive().optional().catch(undefined),
  fasterDeliveryCents: z.number().int().nonnegative().optional().catch(undefined),
});

export function readPrintDeliveryPriority(printingOptions: unknown) {
  const selection = deliverySelectionSchema.safeParse(printingOptions).data;
  const deliveryPriority = selection?.deliveryPriority ?? 'normal';
  return {
    deliveryPriority,
    fasterDeliveryCredits:
      deliveryPriority === 'faster' ? (selection?.fasterDeliveryCredits ?? 0) : 0,
    ...(selection?.fasterDeliveryCents !== undefined && {
      fasterDeliveryCents: deliveryPriority === 'faster' ? selection.fasterDeliveryCents : 0,
    }),
  };
}

export const assetSchema = z.object({
  bucket: z.string().min(1),
  object: z.string().min(1),
  generation: z.string().regex(/^\d+$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().positive(),
});
export const coverDimensionsSchema = z.object({
  width: z.number().positive(),
  height: z.number().positive(),
});
export const proofSchema = z.object({
  interior: assetSchema,
  cover: assetSchema,
  pageCount: z.number().int().positive(),
  sourcePageCount: z.number().int().positive().optional(),
  normalizedPageCount: z.number().int().positive().optional(),
  addedBlankPages: z.number().int().nonnegative().optional(),
  coverDimensions: coverDimensionsSchema.optional(),
  qaPassed: z.boolean(),
  qaCriticalCount: z.number().int().nonnegative(),
  issues: z.array(z.string()).default([]),
  findings: z
    .array(
      z.object({
        code: z.string().min(1),
        severity: z.enum(['critical', 'warning']),
        chapterNumber: z.number().int().positive().optional(),
        pageNumbers: z.array(z.number().int().positive()).optional(),
        nonEmptyLineCount: z.number().int().nonnegative().optional(),
      }),
    )
    .optional(),
  correction: z
    .object({ algorithm: z.string(), available: z.boolean(), attempts: z.array(z.string()) })
    .optional(),
});
export const forceLayoutConfirmationSchema = z.object({
  justification: z.string().trim().min(1).max(1000),
  visualReviewConfirmed: z.literal(true),
});
export const shippingSchema = z.object({
  name: z.string().trim().min(1).max(120),
  street1: z.string().trim().min(1).max(255),
  street2: z.string().trim().max(255).optional(),
  city: z.string().trim().min(1).max(120),
  postcode: z.string().trim().max(20),
  country_code: z.string().regex(/^[A-Z]{2}$/),
  state_code: z.string().trim().max(120).optional(),
  phone_number: z.string().trim().max(30),
  email: z.string().trim().email().max(255),
  recipient_tax_id: z.string().trim().max(40).optional(),
});
const shippingOfferSchema = z.object({
  shippingLevel: z.string().min(1),
  totalEur: z.number().positive(),
  perCopyEur: z.number().positive(),
  printCostExclTaxEur: z.number().nonnegative().optional(),
  shippingCostExclTaxEur: z.number().nonnegative().optional(),
  totalTaxEur: z.number().nonnegative().optional(),
  estimatedArrival: z.object({ earliest: z.iso.date(), latest: z.iso.date() }).optional(),
});
export const quoteSchema = shippingOfferSchema.extend({
  confirmationId: z.string().uuid(),
  podPackageId: z.string().min(1),
  normalizedPageCount: z.number().int().positive().optional(),
  options: z.array(shippingOfferSchema).min(1).optional(),
  cheapestShippingLevel: z.string().min(1).optional(),
  fastestShippingLevel: z.string().min(1).optional(),
});
export const vendorSchema = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
  tracking: z.array(z.string()).default([]),
  externalId: z.string().nullish(),
  orderId: z.union([z.string(), z.number()]).nullish(),
  environment: z.enum(['sandbox', 'production']).optional(),
  createdAt: z.iso.datetime().optional(),
  lines: z
    .array(
      z.object({
        external_id: z.string().nullish(),
        id: z.string().optional(),
        printable_id: z.union([z.string(), z.number()]).nullish(),
        carrier_name: z.string().nullish(),
        status: z
          .object({
            name: z.string(),
            changed: z.string().nullish(),
            messages: z
              .object({
                tracking_id: z.string().nullish(),
                carrier_name: z.string().nullish(),
                tracking_urls: z.array(z.string()).optional(),
              })
              .nullish(),
          })
          .nullish(),
        carrier: z.string().nullish(),
        tracking_id: z.string().nullish(),
        tracking_urls: z.array(z.string()).nullish(),
      }),
    )
    .optional(),
  costs: z
    .object({
      currency: z.string(),
      total: z.number().positive().optional(),
      amountExclTax: z
        .string()
        .regex(/^\d{1,12}(?:\.\d{1,8})?$/)
        .optional(),
      fees: z.array(z.unknown()),
    })
    .optional(),
});
export const printReceiptPolicySchema = z.object({
  provider: z.enum(['manual', 'lulu']),
  automaticFulfillment: z.boolean(),
  proofReviewHours: z.number().int().min(1).max(168),
});

export const emailVariablesSchema = z.object({
  previousProofMayHaveSent: z.boolean().optional(),
  proofEmailAttempted: z.boolean().optional(),
  proofEmailExhausted: z.boolean().optional(),
  proofReviewPlan: z
    .object({
      proofVersion: z.number().int().positive(),
      windowHours: z.number().int().min(1).max(168),
      automaticFulfillment: z.boolean(),
      attemptedAt: z.iso.datetime(),
      objectedAt: z.iso.datetime().optional(),
    })
    .optional(),
  proofReplyReceipts: z
    .record(
      z.string().regex(/^[a-f0-9]{64}$/),
      z.object({
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        outcome: z.enum(['hold_applied', 'already_held']),
        proofVersion: z.number().int().positive(),
      }),
    )
    .optional(),
  email: z.string().trim().email().max(255),
  name: z.string(),
  OrderNumber: z.string(),
  OrderDate: z.string(),
  CreditCost: z.number(),
  PaidAmountCents: z.number().int().nonnegative().optional(),
  numberOfCopies: z.number(),
  storyTitle: z.string(),
  CoverImageURL: z.string(),
  line1: z.string(),
  line2: z.string(),
  city: z.string(),
  stateRegion: z.string(),
  postalCode: z.string(),
  country: z.string(),
  phone: z.string(),
  listenURL: z.string(),
  contactURL: z.string(),
  language: z.string(),
});
export type PrintAsset = z.infer<typeof assetSchema>;
export type PrintProof = z.infer<typeof proofSchema>;
export type PrintQuote = z.infer<typeof quoteSchema>;
export type PrintShippingOffer = z.infer<typeof shippingOfferSchema>;
export type PrintProvider = z.infer<typeof providerSchema>;
export type PrintBinding = z.infer<typeof bindingSchema>;
export type PrintVendor = z.infer<typeof vendorSchema>;

export class PrintError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

export function luluPageCountSupported(binding: PrintBinding, count: number) {
  return count >= (binding === 'hardcover' ? 24 : 32) && count <= 800;
}

export function luluPackageConfigured(binding: PrintBinding) {
  const variable =
    binding === 'hardcover' ? 'LULU_HARDCOVER_POD_PACKAGE_ID' : 'LULU_PAPERBACK_POD_PACKAGE_ID';
  return process.env[variable]?.trim() === LULU_SKUS[binding];
}

export function luluPackageId(binding: PrintBinding) {
  if (!luluPackageConfigured(binding))
    throw new PrintError(
      'lulu_not_configured',
      'Configure the supported A5 Lulu product for this binding.',
      503,
    );
  return LULU_SKUS[binding];
}

export type PrintShippingAddress = z.infer<typeof shippingSchema>;

export function validateLuluShipping(shipping: PrintShippingAddress) {
  const issue = luluAddressIssue(shipping) ?? luluContactIssue(shipping);
  if (issue)
    throw new PrintError('shipping_details_required', luluShippingIssueMessages[issue], 400);
  return {
    ...shipping,
    // Lulu's Spain suggestions can contain a spelled-out province such as Madrid.
    state_code: normalizeShippingSubdivision(shipping.country_code, shipping.state_code),
  };
}
