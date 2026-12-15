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
  retryKey: z.string().uuid().optional(),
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

function unavailable(reason: string) {
  console.info('[Analytics] signup', { reason });
  return NextResponse.json({ reason }, { status: 202 });
}

export async function POST(request: NextRequest) {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (analyticsPrivacyPaused() || (fetchSite && fetchSite !== 'same-origin'))
    return unavailable('privacy_paused');

  const cookie = request.cookies.get(CONSENT_COOKIE_NAME)?.value;
  const evidence = readConsentEvidence(cookie);
  if (!readAnalyticsConsentCookie(cookie) || !evidence) return unavailable('consent_missing');
  const attributionId = z
    .string()
    .uuid()
    .safeParse(request.cookies.get('mythoria_attribution')?.value);
  if (!attributionId.success) return unavailable('receipt_unavailable');

  try {
    if ((await auth()).userId) return unavailable('signed_in');
    const body = entrySchema.safeParse(await request.json().catch(() => undefined));
    if (!body.success) return unavailable('missing_session');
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
          retryKey: body.data.retryKey,
        }));
    if (!handoff) return unavailable(authReference ? 'handoff_reference_lost' : 'missing_session');

    if (
      action === 'signup' &&
      !(await activateSignupHandoff({
        ...evidence,
        ...handoff,
        attributionId: attributionId.data,
        now: occurredAt,
      }))
    )
      return unavailable('handoff_invalid');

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
    return unavailable('signup_handoff_unavailable');
  }
}
