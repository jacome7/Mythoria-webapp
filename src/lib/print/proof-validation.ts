import { proofReviewIdentity } from './proof-review';
import { z } from 'zod';
import {
  assetSchema,
  coverDimensionsSchema,
  forceLayoutConfirmationSchema,
  proofSchema,
  type PrintQuote,
} from './contracts';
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
        (proof.pageCount === edition.pageCount ||
          (edition.pageCount === 32 && proof.pageCount === 33))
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

type ProofRow = {
  proof: unknown;
  proofVersion: number;
  runId: string;
  provider: string;
  layoutReviews?: unknown;
};
const editorial = new Set([
  'chapter_sparse_last_page',
  'double_spaces_detected',
  'inline_font_size_override',
  'excess_whitespace',
  'minor_typography',
]);
const advisory = new Set(['image_below_300_ppi']);
export const manuscriptMissingCode = 'chapter_content_missing';
export function editorialOnly(proof: CompletedProof) {
  const findings = proof.findings ?? [];
  return (
    proof.qaCriticalCount === 0 &&
    findings.some((f) => editorial.has(f.code)) &&
    findings.every(
      (f) => f.severity === 'warning' && (editorial.has(f.code) || advisory.has(f.code)),
    ) &&
    proof.issues.every((code) => advisory.has(code) || findings.some((f) => f.code === code))
  );
}

export function canForceAcceptMissingContent(proof: CompletedProof) {
  const findings = proof.findings ?? [];
  const critical = findings.filter(({ severity }) => severity === 'critical');
  return (
    !proof.qaPassed &&
    critical.length > 0 &&
    proof.qaCriticalCount === critical.length &&
    findings.every(({ severity, code }) =>
      severity === 'critical'
        ? code === manuscriptMissingCode
        : editorial.has(code) || advisory.has(code),
    ) &&
    proof.issues.every((code) => advisory.has(code) || findings.some((f) => f.code === code))
  );
}

const proofDecisionSchema = z.object({
  actor: z.string(),
  proofIdentity: z.string(),
  runId: z.string(),
  proofVersion: z.number(),
});
const layoutAcceptanceSchema = proofDecisionSchema.extend({ acceptedAt: z.iso.datetime() });
const acceptedLayoutSchema = z.union([
  layoutAcceptanceSchema.extend({ method: z.undefined().optional() }),
  layoutAcceptanceSchema.extend({
    method: z.literal('forced'),
    ...forceLayoutConfirmationSchema.shape,
  }),
]);
const manuscriptRecheckSchema = proofDecisionSchema.extend({ checkedAt: z.iso.datetime() });

export function layoutReviewEntry(row: ProofRow) {
  const history = row.layoutReviews as Record<string, Record<string, unknown>> | null | undefined;
  return history?.[row.proofVersion];
}

function matchesProof(
  row: ProofRow,
  proof: CompletedProof,
  entry: z.infer<typeof proofDecisionSchema>,
) {
  return (
    entry.runId === row.runId &&
    entry.proofVersion === row.proofVersion &&
    entry.proofIdentity === proofReviewIdentity(row, proof)
  );
}

export function acceptedLayout(row: ProofRow, proof: CompletedProof) {
  const entry = acceptedLayoutSchema.safeParse(layoutReviewEntry(row)).data;
  if (!entry || !matchesProof(row, proof, entry)) return undefined;
  const eligible =
    entry.method === 'forced'
      ? canForceAcceptMissingContent(proof)
      : editorialOnly(withManuscriptRecheck(row, proof));
  return eligible ? entry : undefined;
}

export function withManuscriptRecheck(row: ProofRow, proof: CompletedProof) {
  const entry = manuscriptRecheckSchema.safeParse(layoutReviewEntry(row)?.manuscriptRecheck).data;
  if (!entry || !matchesProof(row, proof, entry) || !proof.findings) return proof;
  const findings = proof.findings.filter(
    (finding) => finding.code !== manuscriptMissingCode || finding.severity !== 'critical',
  );
  const removed = proof.findings.length - findings.length;
  if (!removed || removed > proof.qaCriticalCount) return proof;
  const issues = findings.some(({ code }) => code === manuscriptMissingCode)
    ? proof.issues
    : proof.issues.filter((code) => code !== manuscriptMissingCode);
  const qaCriticalCount = proof.qaCriticalCount - removed;
  const qaPassed =
    qaCriticalCount === 0 &&
    findings.every(({ code, severity }) => severity === 'warning' && advisory.has(code)) &&
    issues.every((code) => advisory.has(code));
  return { ...proof, qaPassed, qaCriticalCount, findings, issues };
}
// Never persist the effective value back over the renderer's original QA evidence.
export function reviewedProof(row: ProofRow, raw: unknown = row.proof) {
  const original = readCompletedProof(raw);
  if (!original) return null;
  const acceptance = acceptedLayout(row, original);
  if (acceptance?.method === 'forced') {
    return { ...original, qaPassed: true, qaCriticalCount: 0 };
  }
  const proof = withManuscriptRecheck(row, original);
  if (proof.qaCriticalCount || proof.findings?.some((f) => f.severity === 'critical'))
    return { ...proof, qaPassed: false };
  if (proof.findings?.some((f) => editorial.has(f.code)))
    return { ...proof, qaPassed: !!acceptance };
  return proof;
}
