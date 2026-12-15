import { privateJson } from '@/lib/referrals/http';
import { getDirectBalance } from '@/lib/direct-payments/entitlements';
import { directHttpError, requireDirectAuthor } from '@/lib/direct-payments/http';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const author = await requireDirectAuthor();
    return privateJson(await getDirectBalance(author.authorId));
  } catch (error) {
    return directHttpError(error);
  }
}
