import { and, eq, gt, or, isNull } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { currentUser } from '@clerk/nextjs/server';
import { clerkCreationTime } from '@/lib/analytics/signup';
import { consumeSignupHandoff, signupHandoffCookie } from '@/lib/analytics/signup-handoff';
import { getSignupHandoffParam } from '@/lib/auth-return';
import { db } from '@/db';
import { analyticsAttributions } from '@/db/schema';
import { getCurrentAuthor } from '@/lib/auth';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';
import { readAnalyticsConsentCookie } from '@/lib/analytics/consent-server';
import { analyticsPrivacyPaused } from '@/lib/analytics/destinations';
import { linkGrowthRecipient } from '@/lib/growth/measurement-server';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    if (
      analyticsPrivacyPaused() ||
      !readAnalyticsConsentCookie(request.cookies.get(CONSENT_COOKIE_NAME)?.value)
    ) {
      return NextResponse.json({ linked: false });
    }
    const author = await getCurrentAuthor();
    if (!author) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const payload = (await request.json().catch(() => undefined)) as
      { signupReference?: unknown } | undefined;
    if (typeof payload?.signupReference === 'string') {
      const reference = getSignupHandoffParam(payload.signupReference);
      const secret = reference && request.cookies.get(signupHandoffCookie(reference))?.value;
      if (!reference || !secret || !/^[A-Za-z0-9_-]{43}$/.test(secret))
        return NextResponse.json({ linked: false, reason: 'signup_handoff_missing' });
      const now = new Date();
      const clerkUser = await currentUser();
      const occurredAt =
        clerkUser?.id === author.clerkUserId
          ? clerkCreationTime(clerkUser.createdAt, now)
          : undefined;
      const result = await consumeSignupHandoff({
        reference,
        secret,
        authorId: author.authorId,
        clerkUserId: author.clerkUserId,
        occurredAt,
        now,
      });
      const response = NextResponse.json({
        linked: result === 'linked',
        ...(result === 'pending' ? { signUpPending: true } : {}),
        ...(result !== 'linked' && result !== 'pending' ? { reason: result } : {}),
      });
      if (result !== 'pending') {
        response.cookies.set(signupHandoffCookie(reference), '', {
          httpOnly: true,
          sameSite: 'lax',
          secure: process.env.NODE_ENV === 'production',
          path: '/api/analytics/attribution/link',
          maxAge: 0,
        });
      }
      return response;
    }

    const attributionId = request.cookies.get('mythoria_attribution')?.value;
    if (!attributionId) return NextResponse.json({ linked: false });

    const now = new Date();
    const [linked] = await db
      .update(analyticsAttributions)
      .set({ authorId: author.authorId, linkedAt: now })
      .where(
        and(
          eq(analyticsAttributions.attributionId, attributionId),
          gt(analyticsAttributions.expiresAt, now),
          isNull(analyticsAttributions.revokedAt),
          or(
            isNull(analyticsAttributions.authorId),
            eq(analyticsAttributions.authorId, author.authorId),
          ),
        ),
      )
      .returning({ id: analyticsAttributions.attributionId });
    if (!linked) return NextResponse.json({ linked: false });

    await linkGrowthRecipient(attributionId, author.authorId).catch(() => {
      console.warn('[Attribution] Recipient measurement unavailable');
    });
    console.info('[AnalyticsAttributionLink]', { linked: true });

    return NextResponse.json({ linked: true });
  } catch {
    console.error('[AnalyticsAttributionLink]', { outcome: 'link_failed' });
    return NextResponse.json({ error: 'Attribution link failed' }, { status: 500 });
  }
}
