import type { NextRequest } from 'next/server';
import { privateJson } from '@/lib/referrals/http';
import { withPaymentGuard } from '@/lib/direct-payments/payment-guard';

import { directQuoteInput } from '@/lib/direct-payments/order-input';
import { quoteDirectOrder } from '@/lib/direct-payments/orders';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  return withPaymentGuard(request, 'quote', async (author) => {
    const input = directQuoteInput.parse(await request.json());
    return privateJson(await quoteDirectOrder(author.authorId, input));
  });
}
