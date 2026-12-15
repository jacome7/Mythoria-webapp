import { auth } from '@clerk/nextjs/server';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { analyticsPrivacyPaused } from '@/lib/analytics/destinations';
import { readAnalyticsConsentCookie, readConsentEvidence } from '@/lib/analytics/consent-server';
import {
  beginSignupHandoff,
  SIGNUP_HANDOFF_MAX_AGE_SECONDS,
  signupHandoffCookie,
} from '@/lib/analytics/signup-handoff';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (analyticsPrivacyPaused() || (fetchSite && fetchSite !== 'same-origin'))
    return NextResponse.json({ reason: 'privacy_paused' }, { status: 202 });

  const cookie = request.cookies.get(CONSENT_COOKIE_NAME)?.value;
  const evidence = readConsentEvidence(cookie);
  if (!readAnalyticsConsentCookie(cookie) || !evidence)
    return NextResponse.json({ reason: 'consent_missing' }, { status: 202 });
  const attributionId = z
    .string()
    .uuid()
    .safeParse(request.cookies.get('mythoria_attribution')?.value);
  if (!attributionId.success)
    return NextResponse.json({ reason: 'receipt_unavailable' }, { status: 202 });

  try {
    if ((await auth()).userId) return NextResponse.json({ reason: 'signed_in' }, { status: 202 });
    const handoff = await beginSignupHandoff({
      ...evidence,
      attributionId: attributionId.data,
      occurredAt: new Date(),
    });
    if (!handoff) return NextResponse.json({ reason: 'missing_session' }, { status: 202 });
    const response = NextResponse.json({ reference: handoff.reference });
    response.cookies.set(signupHandoffCookie(handoff.reference), handoff.secret, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/analytics/attribution/link',
      maxAge: SIGNUP_HANDOFF_MAX_AGE_SECONDS,
    });
    return response;
  } catch {
    return NextResponse.json({ reason: 'signup_handoff_unavailable' }, { status: 202 });
  }
}
