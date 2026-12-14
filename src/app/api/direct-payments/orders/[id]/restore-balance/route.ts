import { z } from 'zod';
import { privateJson, requireSameOrigin } from '@/lib/referrals/http';
import { directHttpError, requireDirectAuthor } from '@/lib/direct-payments/http';
import {
  getOwnedDirectOrder,
  publicDirectOrder,
  reconcileLocalDirectOrder,
  restoreDirectOrderToBalance,
} from '@/lib/direct-payments/orders';

export const runtime = 'nodejs';

const restoreRequest = z.object({
  consent: z.literal(true),
  restoredAt: z.iso.datetime(),
  expectedCents: z.number().int().nonnegative(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireSameOrigin(request);
    const author = await requireDirectAuthor();
    const id = z.uuid().parse((await params).id);
    const input = restoreRequest.parse(await request.json());
    await reconcileLocalDirectOrder(await getOwnedDirectOrder(author.authorId, id));
    return privateJson({
      order: publicDirectOrder(await restoreDirectOrderToBalance(author.authorId, id, input)),
    });
  } catch (error) {
    return directHttpError(error);
  }
}
