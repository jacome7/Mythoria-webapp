import { getPurchaserAuthorId } from '@/lib/print/purchaser-auth';
import { listPurchaserPrintOrders } from '@/lib/print/purchaser-orders';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET() {
  const authorId = await getPurchaserAuthorId();
  if (!authorId) return Response.json({ error: 'Unauthorized' }, { status: 401, headers });

  const orders = await listPurchaserPrintOrders(authorId);
  return Response.json({ orders }, { headers });
}
