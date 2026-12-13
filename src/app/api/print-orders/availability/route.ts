import { getPurchaserAuthorId } from '@/lib/print/purchaser-auth';
import { hasPurchaserPrintOrders } from '@/lib/print/purchaser-orders';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET() {
  const authorId = await getPurchaserAuthorId();
  if (!authorId) return Response.json({ error: 'Unauthorized' }, { status: 401, headers });

  return Response.json({ hasPrintOrders: await hasPurchaserPrintOrders(authorId) }, { headers });
}
