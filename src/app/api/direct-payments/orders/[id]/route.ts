import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { privateJson, requireSameOrigin } from '@/lib/referrals/http';
import { directHttpError, requireDirectAuthor } from '@/lib/direct-payments/http';
import {
  directOrderNeedsDispatch,
  getOwnedDirectOrder,
  publicDirectOrder,
} from '@/lib/direct-payments/orders';
import { syncDirectStripeOrder } from '@/lib/direct-payments/stripe';
import { getDirectBalance } from '@/lib/direct-payments/entitlements';
import { db } from '@/db';
import { readDirectPrintCheckout } from '@/lib/print/direct-checkout';

export const runtime = 'nodejs';

interface Context {
  params: Promise<{ id: string }>;
}

async function checkoutStatus(params: Context['params'], allowCreate = false) {
  const author = await requireDirectAuthor();
  const id = z.uuid().parse((await params).id);
  const order = await getOwnedDirectOrder(author.authorId, id);
  const updated = await syncDirectStripeOrder(order, allowCreate);
  const [print] =
    updated.order.product === 'print' && updated.order.status === 'consumed'
      ? await readDirectPrintCheckout(db, author.authorId, id)
      : [];
  return privateJson({
    balanceCents: (await getDirectBalance(author.authorId)).balanceCents,
    order: {
      ...publicDirectOrder(updated.order),
      dispatchPending: await directOrderNeedsDispatch(updated.order),
      printTicketPending: print?.fulfillment.status === 'awaiting_ticket',
      ...(updated.order.product === 'print' &&
        updated.order.status === 'consumed' && {
          printOrderAvailable: Boolean(print?.fulfillment.ticketId),
        }),
    },
    checkoutUrl: updated.checkoutUrl,
  });
}

export async function GET(_request: Request, { params }: Context) {
  try {
    return await checkoutStatus(params);
  } catch (error) {
    return directHttpError(error);
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    requireSameOrigin(request);
    return await checkoutStatus(params, true);
  } catch (error) {
    return directHttpError(error);
  }
}
