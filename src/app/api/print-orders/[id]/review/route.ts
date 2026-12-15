import { releaseDuePartners } from '@/lib/print/partner-dispatch';
import { z } from 'zod';
import { after } from 'next/server';
import { PrintError } from '@/lib/print/contracts';
import {
  recordPurchaserPrintProofDecision,
  releaseApprovedLuluOrder,
} from '@/lib/print/fulfillment';
import { getPurchaserAuthorId } from '@/lib/print/purchaser-auth';

const headers = { 'Cache-Control': 'private, no-store' };
const proofVersion = z.number().int().min(1).max(2_147_483_647);
const decisionSchema = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('approve'), proofVersion, confirm: z.literal(true) }),
  z.strictObject({
    decision: z.literal('object'),
    proofVersion,
    reason: z.string().trim().min(1).max(2000),
  }),
]);

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authorId = await getPurchaserAuthorId();
  if (!authorId) return Response.json({ error: 'unauthorized' }, { status: 401, headers });

  const { id } = await params;
  if (!z.uuid().safeParse(id).success)
    return Response.json({ error: 'order_not_found' }, { status: 404, headers });

  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin')
    return Response.json({ error: 'invalid_origin' }, { status: 403, headers });
  const mediaType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (mediaType !== 'application/json')
    return Response.json({ error: 'unsupported_media_type' }, { status: 415, headers });

  const parsed = decisionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'invalid_review' }, { status: 400, headers });

  const { decision, proofVersion: version } = parsed.data;
  try {
    const result = await recordPurchaserPrintProofDecision({
      printRequestId: id,
      authorId,
      proofVersion: version,
      decision,
      ...(parsed.data.decision === 'object' ? { reason: parsed.data.reason } : {}),
    });
    if (decision === 'approve' && result.status === 'approved') {
      after(async () => {
        try {
          await Promise.all([releaseApprovedLuluOrder(id), releaseDuePartners(id)]);
        } catch {
          console.warn('[PrintOrder] Approved release deferred to reconciliation', {
            printRequestId: id,
          });
        }
      });
    }
    return Response.json({ status: result.status }, { headers });
  } catch (error) {
    if (!(error instanceof PrintError)) throw error;
    return Response.json({ error: error.code }, { status: error.status, headers });
  }
}
