import { z } from 'zod';
import { privateJson, requireSameOrigin } from '@/lib/referrals/http';
import { directHttpError, requireDirectAuthor } from '@/lib/direct-payments/http';
import { publicDirectOrder } from '@/lib/direct-payments/orders';
import { cancelDirectOrder } from '@/lib/direct-payments/stripe';

export const runtime = 'nodejs';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireSameOrigin(request);
    const author = await requireDirectAuthor();
    const id = z.uuid().parse((await params).id);
    return privateJson({ order: publicDirectOrder(await cancelDirectOrder(author.authorId, id)) });
  } catch (error) {
    return directHttpError(error);
  }
}
