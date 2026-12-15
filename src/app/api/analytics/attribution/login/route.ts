import { auth, clerkClient, currentUser } from '@clerk/nextjs/server';
import { eq } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { authors } from '@/db/schema';
import { getSignupHandoffParam } from '@/lib/auth-return';
import { readConsentEvidence } from '@/lib/analytics/consent-server';
import { analyticsPrivacyPaused } from '@/lib/analytics/destinations';
import { clerkCreationTime } from '@/lib/analytics/signup';
import { authEntryCookie, recordReturningLogin } from '@/lib/analytics/signup-handoff';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const fetchSite = request.headers.get('sec-fetch-site');
  const evidence = readConsentEvidence(request.cookies.get(CONSENT_COOKIE_NAME)?.value);
  if (analyticsPrivacyPaused() || (fetchSite && fetchSite !== 'same-origin') || !evidence)
    return NextResponse.json({ recorded: false });

  const payload = z
    .object({ reference: z.string() })
    .safeParse(await request.json().catch(() => undefined));
  const reference = payload.success && getSignupHandoffParam(payload.data.reference);
  const attributionId = z
    .string()
    .uuid()
    .safeParse(request.cookies.get('mythoria_attribution')?.value);
  const secret = reference && request.cookies.get(authEntryCookie(reference))?.value;
  if (!reference || !secret || !/^[A-Za-z0-9_-]{43}$/.test(secret) || !attributionId.success)
    return NextResponse.json({ recorded: false });

  try {
    const { userId, sessionId, actor } = await auth();
    if (!userId || !sessionId) return NextResponse.json({ recorded: false }, { status: 401 });
    if (actor) return NextResponse.json({ recorded: false });

    const client = await clerkClient();
    const [session, user, [author]] = await Promise.all([
      client.sessions.getSession(sessionId),
      currentUser(),
      db
        .select({ authorId: authors.authorId })
        .from(authors)
        .where(eq(authors.clerkUserId, userId))
        .limit(1),
    ]);
    if (
      session.id !== sessionId ||
      session.userId !== userId ||
      session.status !== 'active' ||
      session.actor ||
      user?.id !== userId
    )
      return NextResponse.json({ recorded: false });
    const now = new Date();
    const sessionCreatedAt = clerkCreationTime(session.createdAt, now);
    const accountCreatedAt = clerkCreationTime(user.createdAt, now);
    if (!sessionCreatedAt || !accountCreatedAt || !author)
      return NextResponse.json({ recorded: false });

    const recorded = await recordReturningLogin({
      ...evidence,
      reference,
      secret,
      attributionId: attributionId.data,
      authorId: author.authorId,
      sessionId,
      sessionCreatedAt,
      accountCreatedAt,
      now,
    });
    const response = NextResponse.json({ recorded });
    response.cookies.set(authEntryCookie(reference), '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/analytics/attribution',
      maxAge: 0,
    });
    return response;
  } catch {
    return NextResponse.json({ recorded: false }, { status: 503 });
  }
}
