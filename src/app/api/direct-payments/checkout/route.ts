import type { NextRequest } from 'next/server';
import { privateJson, requireSameOrigin } from '@/lib/referrals/http';
import { prepareDirectCheckout } from '@/lib/direct-purchase';
import { readEmailCampaignAttribution } from '@/lib/email-campaign-attribution';
import { requireDirectPayments } from '@/lib/direct-payments/flags';
import { directHttpError, directReturnUrl, requireDirectAuthor } from '@/lib/direct-payments/http';
import { checkoutLocale, directCheckoutInput } from '@/lib/direct-payments/order-input';
import { publicDirectOrder, reserveDirectOrder } from '@/lib/direct-payments/orders';
import { syncDirectStripeOrder } from '@/lib/direct-payments/stripe';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    requireDirectPayments();
    requireSameOrigin(request);
    const author = await requireDirectAuthor();
    const body = await request.json();
    const input = directCheckoutInput.parse(body);
    if (!input.expected) return privateJson({ error: 'quote_required' }, 400);
    let printDestination: { country: string; providerMode: string } | undefined;
    if (input.product === 'print') {
      const { validateDirectPrintSelection } = await import('@/lib/print/checkout');
      const { PrintError } = await import('@/lib/print/contracts');
      try {
        printDestination = await validateDirectPrintSelection(
          body.printSelection,
          author,
          input.targetId,
          input.options,
        );
      } catch (error) {
        if (error instanceof PrintError) return privateJson({ error: error.code }, error.status);
        throw error;
      }
    }
    const locale = checkoutLocale(input.returnPath, author.preferredLocale);
    const returnUrl = directReturnUrl(
      request,
      input.returnPath ?? `/${locale}/payment-return?request=${input.requestKey}`,
    );
    const order = await reserveDirectOrder(author.authorId, input, {
      returnUrl,
      email: author.email,
      locale,
      metadata: {
        ...(printDestination && { printDestination }),
        ...(await prepareDirectCheckout(
          request,
          author.authorId,
          input.expected.stripeCents > 0 ? body.analyticsContext : undefined,
        )),
      },
      emailCampaignRecipientId: readEmailCampaignAttribution(request),
    });
    const updated = await syncDirectStripeOrder(order, true);
    return privateJson({
      order: publicDirectOrder(updated.order),
      checkoutUrl: updated.checkoutUrl,
    });
  } catch (error) {
    return directHttpError(error);
  }
}
