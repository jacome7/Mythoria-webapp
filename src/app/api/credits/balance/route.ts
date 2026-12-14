import { NextResponse } from 'next/server';
import { getCurrentAuthor } from '@/lib/auth';
import { creditService } from '@/db/services';

export async function GET() {
  if (process.env.DIRECT_PAYMENTS_ENABLED === 'true')
    return Response.json(
      { error: 'legacy_endpoint_retired', balance: '/api/direct-payments/balance' },
      { status: 410 },
    );
  try {
    const author = await getCurrentAuthor();
    if (!author) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    const balance = await creditService.getAuthorCreditBalance(author.authorId);
    return NextResponse.json({ balance });
  } catch (e) {
    console.error('Credit balance error', e);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
