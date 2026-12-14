import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { linkReferralFromRequest, referralHttpError } from '@/lib/referrals/http';
import { ReferralError } from '@/lib/referrals/policy';

import { db } from '@/db';
import { paymentService } from '@/db/services';
import { buildCreditOrderConversionInput } from '@/db/services/payment';
import { getCurrentAuthor } from '@/lib/auth';
import { resolveServerAnalyticsContext } from '@/lib/analytics/server-context';
import { normalizeLocale } from '@/utils/locale-utils';
import { readEmailCampaignAttribution } from '@/lib/email-campaign-attribution';
import { resolveAdContextSafely } from '@/lib/openai-ads/context';
import { conversions } from '@/lib/openai-ads/events';
import { enqueueAdConversion } from '@/lib/openai-ads/outbox';
import { isDirectPaymentsEnabled } from '@/lib/direct-payments/flags';

export const runtime = 'nodejs';

interface StripeCheckoutRequest {
  checkoutAttemptId: string;
  creditPackages: Array<{
    packageId: number;
    quantity: number;
  }>;
  locale?: string;
  analyticsContext?: unknown;
}

function getRequestOrigin(request: NextRequest): string {
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_BASE_URL) {
    return process.env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, '');
  }

  const origin = request.headers.get('origin');
  if (origin) {
    return origin.replace(/\/$/, '');
  }

  const host = request.headers.get('host');
  if (host && !host.includes('0.0.0.0')) {
    const protocol = request.headers.get('x-forwarded-proto') || 'https';
    return `${protocol}://${host}`;
  }

  return (process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
}

async function validateCreditPackages(
  creditPackages: StripeCheckoutRequest['creditPackages'],
): Promise<NextResponse | null> {
  if (!creditPackages || !Array.isArray(creditPackages) || creditPackages.length === 0) {
    return NextResponse.json({ error: 'Credit packages are required' }, { status: 400 });
  }

  for (const pkg of creditPackages) {
    if (!Number.isInteger(pkg.packageId) || !Number.isInteger(pkg.quantity) || pkg.quantity <= 0) {
      return NextResponse.json({ error: 'Invalid package data' }, { status: 400 });
    }

    const creditPackage = await paymentService.getCreditPackage(pkg.packageId);
    if (!creditPackage) {
      return NextResponse.json({ error: `Invalid package ID: ${pkg.packageId}` }, { status: 400 });
    }
  }

  return null;
}

export async function POST(request: NextRequest) {
  if (isDirectPaymentsEnabled()) {
    return NextResponse.json({ error: 'credit_topups_retired' }, { status: 410 });
  }
  try {
    const author = await getCurrentAuthor();
    if (!author) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body: StripeCheckoutRequest = await request.json();
    if (!z.uuid().safeParse(body.checkoutAttemptId).success)
      return NextResponse.json({ error: 'checkout_attempt_required' }, { status: 400 });
    await linkReferralFromRequest(request, author.authorId);
    const validationError = await validateCreditPackages(body.creditPackages);
    if (validationError) {
      return validationError;
    }

    const locale = normalizeLocale(body.locale || author.preferredLocale || undefined);
    const origin = getRequestOrigin(request);
    const successUrl = `${origin}/${locale}/buy-credits?payment=stripe_success&session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${origin}/${locale}/buy-credits?payment=cancel`;
    const {
      context: analyticsContext,
      consent: analyticsConsent,
      attributionId,
    } = await resolveServerAnalyticsContext({
      browserContext: body.analyticsContext,
      requireMatchingSession: true,
      attributionId: request.cookies.get('mythoria_attribution')?.value,
      authorId: author.authorId,
      storedConsentValue: request.cookies.get('mythoria_consent')?.value,
    });
    if (analyticsConsent && !analyticsContext) {
      console.warn('[Analytics] Stripe checkout has no consented GA4 context');
    }
    const adContext = await resolveAdContextSafely({
      headers: request.headers,
      cookies: request.cookies,
      authorId: author.authorId,
    });

    const { order, checkoutSession, ecommerce } = await paymentService.createStripeCheckoutSession({
      userId: author.authorId,
      email: author.email,
      displayName: author.displayName,
      phone: author.mobilePhone,
      creditPackages: body.creditPackages,
      locale,
      successUrl,
      cancelUrl,
      idempotencyKey: body.checkoutAttemptId,
      ...(analyticsContext
        ? { analyticsContext: { ...analyticsContext, userId: author.clerkUserId } }
        : {}),
      analyticsConsent,
      attributionId,
      emailCampaignRecipientId: readEmailCampaignAttribution(request),
      adContext,
    });

    if (!checkoutSession.url) {
      return NextResponse.json({ error: 'Stripe checkout URL was not created' }, { status: 502 });
    }

    // The Stripe session already exists: an ad tracking failure must not fail the checkout.
    let adEventId: string | undefined;
    try {
      const adConversion = conversions.checkoutStarted(buildCreditOrderConversionInput(order));
      await enqueueAdConversion(db, {
        conversion: adConversion,
        authorId: author.authorId,
        adContext,
      });
      adEventId = adConversion.eventId;
    } catch (adError) {
      console.error('[AdConversionOutbox] checkout_started could not be built', {
        error: adError instanceof Error ? adError.name : 'unknown',
      });
    }

    return NextResponse.json({
      success: true,
      checkoutUrl: checkoutSession.url,
      checkoutSessionId: checkoutSession.id,
      orderId: order.orderId,
      amount: order.amount,
      currency: order.currency,
      credits: (order.creditBundle as { credits: number }).credits,
      ecommerce,
      ...(adEventId ? { adEventId } : {}),
    });
  } catch (error) {
    if (error instanceof ReferralError) return referralHttpError(error);
    console.error('Error creating Stripe checkout session:', error);

    if (error instanceof Error && error.message.includes('STRIPE_SECRET_KEY')) {
      return NextResponse.json(
        { error: 'Stripe payment service is not configured.' },
        { status: 503 },
      );
    }

    return NextResponse.json(
      { error: 'Failed to create Stripe checkout session' },
      { status: 500 },
    );
  }
}
