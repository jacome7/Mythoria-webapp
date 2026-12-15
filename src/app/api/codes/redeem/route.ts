import { NextRequest } from 'next/server';
import { requireSameOrigin } from '@/lib/referrals/http';
import { directHttpError, directPaymentLogger } from '@/lib/direct-payments/http';
import { db } from '@/db';
import { promotionCodeService } from '@/db/services';
import { getCurrentAuthor } from '@/lib/auth';
import { resolveAdContextSafely } from '@/lib/openai-ads/context';
import { conversions } from '@/lib/openai-ads/events';
import { enqueueAdConversion } from '@/lib/openai-ads/outbox';

export async function POST(req: NextRequest) {
  try {
    const author = await getCurrentAuthor();
    if (!author) {
      return Response.json(
        { error: { code: 'auth_required', message: 'Authentication required.' } },
        { status: 401 },
      );
    }
    requireSameOrigin(req);
    const body = await req.json().catch(() => ({}));
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    if (!code || code.length > 64)
      return Response.json({ error: { code: 'invalid_code' } }, { status: 400 });

    const result = await promotionCodeService.redeem(author.authorId, code);
    if (!result.ok) {
      if (result.error === 'payments_paused')
        return Response.json({ error: { code: 'payments_paused' } }, { status: 503 });
      // Per requirement: use generic invalid code messaging for all failures
      return Response.json(
        { error: { code: 'invalid_code', message: 'Invalid or inactive code.' } },
        { status: 400 },
      );
    }

    let adEventId: string | undefined;
    if (result.redemptionId) {
      const adConversion = conversions.promoCodeRedeemed(result.redemptionId);
      adEventId = adConversion.eventId;
      try {
        await enqueueAdConversion(db, {
          conversion: adConversion,
          authorId: author.authorId,
          adContext: await resolveAdContextSafely({
            headers: req.headers,
            cookies: req.cookies,
            authorId: author.authorId,
          }),
        });
      } catch {
        // The redemption is already committed. A measurement fault must not prompt a second redemption.
        directPaymentLogger.warn('voucher_tracking_unavailable');
      }
    }

    // Do not return a localized success message here; clients handle localization via next-intl.
    return Response.json({ ...result, ...(adEventId ? { adEventId } : {}) });
  } catch (err) {
    return directHttpError(err);
  }
}
