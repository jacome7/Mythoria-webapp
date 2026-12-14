import type { NextRequest } from 'next/server';
import { privateJson, requireSameOrigin } from '@/lib/referrals/http';
import { requireDirectPayments } from '@/lib/direct-payments/flags';
import { directHttpError, requireDirectAuthor } from '@/lib/direct-payments/http';
import { directQuoteInput } from '@/lib/direct-payments/order-input';
import { quoteDirectOrder } from '@/lib/direct-payments/orders';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    requireDirectPayments();
    requireSameOrigin(request);
    const author = await requireDirectAuthor();
    const input = directQuoteInput.parse(await request.json());
    return privateJson(await quoteDirectOrder(author.authorId, input));
  } catch (error) {
    return directHttpError(error);
  }
}
