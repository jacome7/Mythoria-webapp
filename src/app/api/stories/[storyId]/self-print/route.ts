import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  PremiumBookContractError,
  hasPremiumBookMarker,
  readPremiumBookMarker,
} from '@/lib/premium-children-book/contract';
import { loadPublishedPremiumBook } from '@/lib/premium-children-book/storage';
import {
  pendingPremiumSelfPrintPin,
  selfPrintExecutionReference,
} from '@/lib/premium-children-book/self-print';
import { randomUUID } from 'crypto';
import { getTranslations } from 'next-intl/server';
import { getCurrentAuthor } from '@/lib/auth';
import { creditService, pricingService, storyService } from '@/db/services';
import { SELF_PRINTING_SERVICE_CODE } from '@/constants/pricing';
import { resolveServerAnalyticsContext } from '@/lib/analytics/server-context';
import { InsufficientProductCreditsError, startProductGeneration } from '@/lib/product-generation';
import { launchSelfPrintWorkflow } from '@/lib/product-launch';
import { resolveAdContextSafely } from '@/lib/openai-ads/context';
import { adEventId } from '@/lib/openai-ads/events';
import { DirectPaymentError, isDirectPaymentsEnabled } from '@/lib/direct-payments';
import { findSelfPrintPurchase, loadSelfPrintFiles } from '@/lib/print/self-print-downloads';

interface SelfPrintRequestBody {
  email?: string;
  emails?: string[];
  ccAccountEmail?: boolean;
  generateCMYK?: boolean;
  analyticsContext?: unknown;
  directOrderId?: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const privateHeaders = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ storyId: string }> },
) {
  const author = await getCurrentAuthor();
  if (!author) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { storyId } = await params;
  const run = request.nextUrl.searchParams.get('run');
  const part = request.nextUrl.searchParams.get('part');
  if (
    !z.uuid().safeParse(storyId).success ||
    (run && !z.uuid().safeParse(run).success) ||
    (part && (!run || !['cover', 'interior'].includes(part)))
  ) {
    return NextResponse.json({ error: 'Invalid PDF request' }, { status: 400 });
  }
  try {
    const purchase = await findSelfPrintPurchase(author.authorId, storyId, run ?? undefined);
    if (!part) {
      return NextResponse.json(
        { purchase: purchase && { runId: purchase.runId, status: purchase.status } },
        { headers: privateHeaders },
      );
    }
    if (purchase?.status === 'completed') {
      const files = await loadSelfPrintFiles(author.authorId, storyId, purchase.runId);
      const file = files?.find((item) => item.part === part);
      if (file) return NextResponse.redirect(file.href, { headers: privateHeaders });
    }
    return NextResponse.json(
      { error: 'PDF unavailable' },
      { status: 404, headers: privateHeaders },
    );
  } catch {
    return NextResponse.json(
      { error: 'PDF unavailable' },
      { status: 503, headers: privateHeaders },
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ storyId: string }> },
) {
  const author = await getCurrentAuthor();

  if (!author) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const { storyId } = await params;

  let body: SelfPrintRequestBody = {};
  try {
    body = (await request.json()) as SelfPrintRequestBody;
  } catch {
    body = {};
  }

  const requestedEmails: string[] = [];
  const direct = isDirectPaymentsEnabled() || body.directOrderId !== undefined;
  if (body.directOrderId !== undefined && !z.uuid().safeParse(body.directOrderId).success) {
    return NextResponse.json({ success: false, error: 'invalid_order' }, { status: 400 });
  }
  if (Array.isArray(body.emails)) {
    requestedEmails.push(...body.emails);
  }
  if (body.email) {
    requestedEmails.push(body.email);
  }

  const normalizedRequestedEmails: string[] = [];
  const seenEmails = new Set<string>();
  for (const email of requestedEmails) {
    const trimmed = email?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seenEmails.has(key)) continue;
    seenEmails.add(key);
    normalizedRequestedEmails.push(trimmed);
  }

  const invalidEmails = normalizedRequestedEmails.filter((email) => !EMAIL_REGEX.test(email));
  if (invalidEmails.length > 0) {
    return NextResponse.json(
      {
        success: false,
        error: `Please double-check these email addresses: ${invalidEmails.join(', ')}`,
      },
      { status: 400 },
    );
  }

  if (!author.email) {
    return NextResponse.json(
      {
        success: false,
        error: 'We could not find your account email. Update your profile and try again.',
      },
      { status: 400 },
    );
  }

  try {
    const story = await storyService.getStoryById(storyId);
    if (!story) {
      return NextResponse.json({ success: false, error: 'Story not found.' }, { status: 404 });
    }

    if (story.status !== 'published') {
      return NextResponse.json(
        { success: false, error: 'Only published stories can be downloaded.' },
        { status: 409 },
      );
    }

    const isOwner = story.authorId === author.authorId;
    const isPremium = hasPremiumBookMarker(story.features);
    if (!isOwner && (isPremium || !story.isPublic)) {
      return NextResponse.json(
        {
          success: false,
          error: 'You do not have access to download this story.',
        },
        { status: 403 },
      );
    }

    const premiumBook = isPremium ? readPremiumBookMarker(story.features) : null;
    if (
      isPremium &&
      (premiumBook?.state !== 'published' ||
        !(await loadPublishedPremiumBook(storyId, story.authorId, story.features)))
    ) {
      return NextResponse.json(
        { success: false, error: 'premium_edition_unavailable' },
        { status: 409 },
      );
    }

    const pricing = direct
      ? null
      : await pricingService.getPricingByServiceCode(
          (await pricingService.getStoryProductProfile(storyId)) === 'biographer'
            ? 'biographerPrintOrder'
            : SELF_PRINTING_SERVICE_CODE,
        );
    if (!direct && !pricing) {
      return NextResponse.json(
        { success: false, error: 'Self-print pricing not configured.' },
        { status: 500 },
      );
    }

    const currentBalance = await creditService.getAuthorCreditBalance(author.authorId);
    const analytics = await resolveServerAnalyticsContext({
      browserContext: body.analyticsContext,
      attributionId: request.cookies.get('mythoria_attribution')?.value,
      authorId: author.authorId,
      storedConsentValue: request.cookies.get('mythoria_consent')?.value,
    });
    const adContext = await resolveAdContextSafely({
      headers: request.headers,
      cookies: request.cookies,
      authorId: author.authorId,
    });
    const started = await startProductGeneration({
      actionType: 'self_print',
      authorId: author.authorId,
      userId: author.clerkUserId,
      storyId,
      idempotencyKey: request.headers.get('idempotency-key')?.trim() || randomUUID(),
      creditsSpent: pricing?.credits ?? 0,
      ...(body.directOrderId && {
        directOrderId: body.directOrderId,
        directOptions: {
          recipients: normalizedRequestedEmails.map((email) => email.toLowerCase()).sort(),
          locale: story.storyLanguage || 'en-US',
          generateCMYK: body.generateCMYK !== false,
        },
      }),
      creditEventType: 'selfPrinting',
      ...(premiumBook?.state === 'published' && {
        premiumSelfPrint: { premiumBook, generateCMYK: body.generateCMYK !== false },
      }),
      attributionId: analytics.attributionId,
      analyticsContext: analytics.context,
      analyticsConsent: analytics.consent,
      primaryIntent: analytics.primaryIntent,
      landingSlug: analytics.landingSlug,
      adContext,
    });
    const workflowId = started.request.runId;

    if (started.request.fundingSource === 'survey_reward') {
      return NextResponse.json(
        { success: false, error: 'A self-print request is already being prepared.' },
        { status: 409 },
      );
    }

    if (started.request.status === 'failed') {
      return NextResponse.json(
        { success: false, error: 'Previous self-print request failed; retry the request' },
        { status: 409 },
      );
    }
    if (started.request.status !== 'pending') {
      return NextResponse.json({
        success: true,
        storyId,
        workflowId,
        executionId: selfPrintExecutionReference(started.request.queueReference),
        message: 'Self-print workflow already started',
        recipients: normalizedRequestedEmails,
        creditsDeducted: started.request.creditsSpent,
        balance: { previous: currentBalance, current: started.remainingCredits },
        adEventId: adEventId.selfPrint(workflowId),
      });
    }

    const pendingPin = pendingPremiumSelfPrintPin(started.request);
    if (isPremium && !pendingPin) {
      return NextResponse.json(
        { success: false, error: 'premium_edition_unavailable' },
        { status: 409 },
      );
    }
    const launched = await launchSelfPrintWorkflow({
      storyId,
      workflowId,
      locale: story.storyLanguage || 'en-US',
      recipients: normalizedRequestedEmails.map((email) => ({ email })),
      generateCMYK: pendingPin?.generateCMYK ?? body.generateCMYK !== false,
      ...(pendingPin ? { premiumBook: pendingPin.premiumBook } : {}),
      requestedByAuthorId: author.authorId,
      requestedByEmail: author.email,
      includeStoryAuthorEmail: isOwner,
      ...(direct && { preserveAmbiguous: true, retry: started.duplicate }),
    });
    if (!launched.ok) {
      const t = await getTranslations({
        locale: author.preferredLocale || 'en-US',
        namespace: 'SelfPrintModal',
      });

      if (launched.retryable) {
        return NextResponse.json(
          { success: false, error: t('errors.generic'), retryable: true },
          { status: 503 },
        );
      }

      return NextResponse.json(
        {
          success: false,
          error: t(direct ? 'errors.generic' : 'errors.workflowQueueFailed'),
          ...(!direct && { creditsDeducted: 0 }),
        },
        { status: 502 },
      );
    }
    const workflowResult = launched.result;

    return NextResponse.json({
      success: true,
      storyId,
      workflowId: workflowResult.workflowId ?? workflowId,
      executionId: workflowResult.executionId,
      message: workflowResult.message ?? 'Self-print workflow started',
      recipients: workflowResult.recipients,
      creditsDeducted: started.request.creditsSpent,
      balance: {
        previous: currentBalance,
        current: started.remainingCredits,
      },
      adEventId: adEventId.selfPrint(workflowId),
    });
  } catch (error) {
    if (error instanceof DirectPaymentError) {
      return NextResponse.json({ success: false, error: error.code }, { status: error.status });
    }
    if (error instanceof PremiumBookContractError) {
      return NextResponse.json(
        { success: false, error: 'premium_edition_unavailable' },
        { status: 409 },
      );
    }
    if (error instanceof InsufficientProductCreditsError) {
      const pricing = await pricingService.getPricingByServiceCode(
        (await pricingService.getStoryProductProfile(storyId)) === 'biographer'
          ? 'biographerPrintOrder'
          : SELF_PRINTING_SERVICE_CODE,
      );
      const required = pricing?.credits ?? 0;
      return NextResponse.json(
        {
          success: false,
          error: 'Insufficient credits',
          required,
          available: error.available,
          shortfall: Math.max(0, required - error.available),
        },
        { status: 402 },
      );
    }
    console.error('Error handling self-print request', error);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
