import { auth } from '@clerk/nextjs/server';
import { eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { authors, analyticsOutbox } from '@/db/schema';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';
import { checkoutObservation, checkoutSignalParams } from '@/lib/analytics/checkout-signals';
import { readConsentEvidence } from '@/lib/analytics/consent-server';
import { getServerAnalyticsDestination } from '@/lib/analytics/destinations';
import { resolveServerAnalyticsContext } from '@/lib/analytics/server-context';

export const runtime = 'nodejs';

// On private pages use only this owner's recent receipt. No new browser tag,
// cookie identity, retrospective enrichment or revenue can originate here.
export async function POST(request: NextRequest) {
  const skip = () => NextResponse.json({ recorded: false });
  const occurredAt = new Date();
  const storedConsentValue = request.cookies.get(CONSENT_COOKIE_NAME)?.value;
  const evidence = readConsentEvidence(storedConsentValue);
  const receipt = z.string().uuid().safeParse(request.cookies.get('mythoria_attribution')?.value);
  if (
    !getServerAnalyticsDestination() ||
    !evidence ||
    !receipt.success ||
    request.headers.get('sec-fetch-site') !== 'same-origin' ||
    !request.headers.get('content-type')?.startsWith('application/json')
  )
    return skip();
  try {
    const body = checkoutObservation.safeParse(await request.json());
    if (!body.success || body.data.grant !== evidence.consentChoiceAt.getTime()) return skip();
    const { userId, actor, sessionId } = await auth();
    if (!userId || !sessionId || actor) return skip();
    const [author] = await db
      .select({ authorId: authors.authorId })
      .from(authors)
      .where(eq(authors.clerkUserId, userId))
      .limit(1);
    if (!author) return skip();
    const { signal, engagement, grant } = body.data;
    const { context, consent, attributionId } = await resolveServerAnalyticsContext({
      authorId: author.authorId,
      attributionId: receipt.data,
      storedConsentValue,
      occurredAt,
    });
    if (!context?.sessionId || consent?.actionGrantMs !== grant || attributionId !== receipt.data)
      return skip();
    const params = checkoutSignalParams(signal, occurredAt);
    if (!params) return skip();
    // Count each coarse selection or failure once per receipt and GA session.
    const key = createHash('sha256')
      .update(JSON.stringify([attributionId, context.sessionId, grant, params]))
      .digest('hex');
    await db
      .insert(analyticsOutbox)
      .values({
        dedupeKey: signal.name + ':' + key,
        eventName: signal.name,
        authorId: author.authorId,
        attributionId,
        clientId: context.clientId,
        sessionId: context.sessionId,
        consent,
        engagementTimeMsec: engagement,
        occurredAt,
        params,
      })
      .onConflictDoNothing();
    return NextResponse.json({ recorded: true });
  } catch {
    return skip();
  }
}
