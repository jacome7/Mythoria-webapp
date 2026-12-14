import { z } from 'zod';
import { checkoutRequest, CheckoutError } from './checkout-client';

// A failed or ambiguous copy must never turn into an edit of the original.
export async function createTranslationCopy(sourceId: string) {
  const result = await checkoutRequest<{ story?: { storyId?: string }; success?: boolean }>(
    `/api/my-stories/${sourceId}`,
    { action: 'duplicate' },
  );
  const copy = z.uuid().safeParse(result?.story?.storyId);
  if (
    !copy.success ||
    result?.success !== true ||
    copy.data.toLowerCase() === sourceId.toLowerCase()
  ) {
    throw new CheckoutError('invalid_copy');
  }
  return copy.data;
}
