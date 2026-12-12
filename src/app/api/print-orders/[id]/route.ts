import { getPurchaserAuthorId } from '@/lib/print/purchaser-auth';
import { getPurchaserPrintOrder } from '@/lib/print/purchaser-orders';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const authorId = await getPurchaserAuthorId();
  if (!authorId) return Response.json({ error: 'Unauthorized' }, { status: 401, headers });

  const { id } = await params;
  const order = await getPurchaserPrintOrder(authorId, id);
  if (!order) return Response.json({ error: 'Order not found' }, { status: 404, headers });

  return Response.json({ order }, { headers });
}
