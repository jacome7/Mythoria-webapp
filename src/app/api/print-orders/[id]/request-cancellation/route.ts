import { z } from 'zod';
import { requestPrintCancellation } from '@/lib/print/cancellation';
import { PrintError } from '@/lib/print/contracts';
import { getPurchaserAuthorId } from '@/lib/print/purchaser-auth';

const headers = { 'Cache-Control': 'private, no-store' };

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
  const body = await request.json().catch(() => null);
  if (!z.strictObject({ confirm: z.literal(true) }).safeParse(body).success)
    return Response.json({ error: 'invalid_cancellation_request' }, { status: 400, headers });

  try {
    return Response.json(await requestPrintCancellation(authorId, id), { headers });
  } catch (error) {
    if (!(error instanceof PrintError)) throw error;
    return Response.json({ error: error.code }, { status: error.status, headers });
  }
}
