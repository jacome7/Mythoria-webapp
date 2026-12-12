import { z } from 'zod';
import { assetSchema, coverDimensionsSchema, proofSchema, type PrintQuote } from './contracts';
import type { PremiumSquareEdition } from './premium-edition';

const completedProofSchema = proofSchema.extend({
  podPackageId: z.string().optional(),
  interiorValidationId: z.string().optional(),
  coverValidationId: z.string().optional(),
  squareLuluValidated: z.literal(true).optional(),
  a5LuluValidated: z.literal(true).optional(),
});

export type CompletedProof = z.infer<typeof completedProofSchema>;

const luluPreparationSchema = z.object({
  podPackageId: z.string(),
  interior: assetSchema,
  pageCount: z.number().int().positive(),
  interiorValidationId: z.string().optional(),
  coverParameters: z
    .object({ pageCount: z.number().int().positive(), dimensions: coverDimensionsSchema })
    .optional(),
  renderedProof: proofSchema.optional(),
  coverValidationId: z.string().optional(),
});

export type LuluPreparation = z.infer<typeof luluPreparationSchema>;

export function readLuluPreparation(value: unknown) {
  const preparation = z
    .object({ luluPreparation: luluPreparationSchema })
    .or(z.object({ squareLuluPreparation: luluPreparationSchema }))
    .safeParse(value).data;
  return (
    preparation &&
    ('luluPreparation' in preparation
      ? preparation.luluPreparation
      : preparation.squareLuluPreparation)
  );
}

export function readCompletedProof(value: unknown) {
  return completedProofSchema.safeParse(value).data ?? null;
}

export function acceptedPageCount(source: number, normalized: number) {
  return normalized === source || (source % 2 === 1 && normalized === source + 1);
}

export function hasLuluFileValidation(
  proof: CompletedProof | null,
  edition: PremiumSquareEdition | null,
): proof is CompletedProof & { normalizedPageCount: number } {
  return Boolean(
    proof?.interiorValidationId &&
    proof.coverValidationId &&
    proof.coverDimensions &&
    proof.qaPassed &&
    proof.qaCriticalCount === 0 &&
    proof.sourcePageCount === proof.pageCount &&
    proof.normalizedPageCount !== undefined &&
    acceptedPageCount(proof.pageCount, proof.normalizedPageCount) &&
    proof.addedBlankPages === proof.normalizedPageCount - proof.pageCount &&
    (edition
      ? proof.squareLuluValidated &&
        proof.podPackageId === edition.podPackageId &&
        proof.pageCount === edition.pageCount
      : proof.a5LuluValidated),
  );
}

export function isReadyLuluProof(
  proof: CompletedProof | null,
  edition: PremiumSquareEdition | null,
  quote: PrintQuote | null,
) {
  if (!proof || !quote || proof.podPackageId !== quote.podPackageId) return false;
  const normalized = proof.normalizedPageCount ?? proof.pageCount;
  if ((quote.normalizedPageCount ?? proof.pageCount) !== normalized) return false;
  if (hasLuluFileValidation(proof, edition)) return true;

  // Legacy A5 quotes were only persisted after both files validated. Their covers used the source
  // page count, so a recorded supplier-added blank requires a revised pair before release.
  return Boolean(
    !edition &&
    proof.qaPassed &&
    proof.qaCriticalCount === 0 &&
    proof.coverDimensions &&
    proof.interiorValidationId &&
    proof.coverValidationId &&
    (proof.sourcePageCount ?? proof.pageCount) === proof.pageCount &&
    normalized === proof.pageCount &&
    !proof.addedBlankPages,
  );
}
