import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { PrintAsset, PrintProof } from './contracts';

const proofReviewSchema = z.object({
  proofIdentity: z.string().regex(/^[a-f0-9]{64}$/),
  sentAt: z.iso.datetime(),
  deadline: z.iso.datetime(),
  durationHours: z.number().int().min(1).max(168),
  automaticLuluRelease: z.boolean(),
  approvedAt: z.iso.datetime().optional(),
  objectedAt: z.iso.datetime().optional(),
});

export const proofReviewIssueSchema = z.object({
  proofVersion: z.number().int().positive(),
  reason: z.string().max(2000),
  reportedAt: z.iso.datetime(),
  urgency: z.enum(['hold', 'urgent_review', 'stale_version']),
  resolvedAt: z.iso.datetime().optional(),
});

const issueHistorySchema = z.record(z.string(), proofReviewIssueSchema);
export type ProofReviewSnapshot = z.infer<typeof proofReviewSchema>;
export type ProofReviewIssue = z.infer<typeof proofReviewIssueSchema>;

type ReviewRow = { proofReviews: unknown; proofVersion: number };

export function readProofReview(row: ReviewRow, version = row.proofVersion) {
  const history = row.proofReviews as Record<string, unknown> | null | undefined;
  return proofReviewSchema.safeParse(history?.[version]).data;
}

export function readProofReviewIssues(issues: unknown) {
  return issueHistorySchema.safeParse(issues).data ?? {};
}

export function proofReviewIdentity(
  row: Pick<ReviewRow, 'proofVersion'> & { runId: string; provider: string },
  proof: Pick<PrintProof, 'interior' | 'cover'>,
) {
  function fileIdentity(file: PrintAsset) {
    return [file.bucket, file.object, file.generation, file.sha256];
  }
  return createHash('sha256')
    .update(
      JSON.stringify([
        row.proofVersion,
        row.runId,
        row.provider,
        fileIdentity(proof.interior),
        fileIdentity(proof.cover),
      ]),
    )
    .digest('hex');
}

export function getPrintProofReview(row: ReviewRow, now = new Date()) {
  const review = readProofReview(row);
  if (!review) {
    return {
      status: 'staff_review' as const,
      sentAt: null,
      deadline: null,
      durationHours: null,
      approvedAt: null,
      objectedAt: null,
      automaticLuluRelease: false,
    };
  }
  let status: 'objection' | 'approved' | 'window_ended' | 'awaiting_response';
  if (review.objectedAt) status = 'objection';
  else if (review.approvedAt) status = 'approved';
  else if (now.getTime() >= Date.parse(review.deadline)) status = 'window_ended';
  else status = 'awaiting_response';
  return {
    status,
    deadline: review.deadline,
    sentAt: review.sentAt,
    durationHours: review.durationHours,
    approvedAt: review.approvedAt ?? null,
    objectedAt: review.objectedAt ?? null,
    automaticLuluRelease: review.automaticLuluRelease,
  };
}
