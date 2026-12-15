import { auth } from '@clerk/nextjs/server';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { analyticsPrivacyPaused, isGaClientId } from '@/lib/analytics/destinations';
import { readAnalyticsConsentCookie, readConsentEvidence } from '@/lib/analytics/consent-server';
import {
  activateSignupHandoff,
  authEntryCookie,
  beginSignupHandoff,
  SIGNUP_HANDOFF_MAX_AGE_SECONDS,
  signupHandoffCookie,
} from '@/lib/analytics/signup-handoff';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';
import { getSignupHandoffParam } from '@/lib/auth-return';

export const runtime = 'nodejs';

const entrySchema = z.object({
  action: z.enum(['prepare', 'signup']),
  authReference: z.string().uuid().optional(),
  useExistingReceipt: z.boolean().optional(),
  analyticsContext: z
    .object({
      clientId: z.string().refine(isGaClientId),
      sessionId: z.number().int().positive(),
    })
    .optional(),
});

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  maxAge: SIGNUP_HANDOFF_MAX_AGE_SECONDS,
};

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
    const body = entrySchema.safeParse(await request.json().catch(() => undefined));
    if (!body.success) return NextResponse.json({ reason: 'missing_session' }, { status: 202 });
    const { action, analyticsContext } = body.data;
    const authReference = getSignupHandoffParam(body.data.authReference);
    const occurredAt = new Date();
    const originalSecret =
      authReference && request.cookies.get(authEntryCookie(authReference))?.value;
    const handoff = authReference
      ? action === 'signup' && originalSecret && /^[A-Za-z0-9_-]{43}$/.test(originalSecret)
        ? { reference: authReference, secret: originalSecret }
        : undefined
      : (analyticsContext || body.data.useExistingReceipt) &&
        (await beginSignupHandoff({
          ...evidence,
          attributionId: attributionId.data,
          occurredAt,
          analyticsContext,
          prepareSignIn: action === 'prepare',
        }));
    if (!handoff) return NextResponse.json({ reason: 'missing_session' }, { status: 202 });

    if (
      action === 'signup' &&
      !(await activateSignupHandoff({
        ...evidence,
        ...handoff,
        attributionId: attributionId.data,
        now: occurredAt,
      }))
    )
      return NextResponse.json({ reason: 'missing_session' }, { status: 202 });

    const response = NextResponse.json({ reference: handoff.reference });
    response.cookies.set(authEntryCookie(handoff.reference), handoff.secret, {
      ...cookieOptions,
      path: '/api/analytics/attribution',
    });
    if (action === 'signup') {
      response.cookies.set(signupHandoffCookie(handoff.reference), handoff.secret, {
        ...cookieOptions,
        path: '/api/analytics/attribution/link',
      });
    }
    return response;
  } catch {
    return NextResponse.json({ reason: 'signup_handoff_unavailable' }, { status: 202 });
  }
}
