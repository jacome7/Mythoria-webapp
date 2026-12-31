import { createHash } from 'node:crypto';
import type { NextRequest, NextResponse } from 'next/server';
import { privateJson, requireSameOrigin } from '@/lib/referrals/http';
import { directHttpError, directPaymentLogger, requireDirectAuthor } from './http';

type Author = Awaited<ReturnType<typeof requireDirectAuthor>>;
type Window = { start: number; count: number; logged: boolean };
type Activity = { burst: Window; invalid: Window };

// Best-effort per Cloud Run instance. Both endpoints share the same authenticated budget.
const activity = new Map<string, Activity>();
const minute = 60_000;
const invalidWindow = 10 * minute;

function currentWindow(previous: Window | undefined, now: number, duration: number) {
  return previous && now < previous.start + duration
    ? previous
    : { start: now, count: 0, logged: false };
}

export async function withPaymentGuard(
  request: NextRequest,
  endpoint: 'quote' | 'checkout',
  handle: (author: Author) => Promise<NextResponse>,
) {
  let author: Author;
  try {
    requireSameOrigin(request);
    author = await requireDirectAuthor();
  } catch (error) {
    return directHttpError(error);
  }
  const now = Date.now();
  const key = createHash('sha256').update(author.authorId).digest('hex').slice(0, 24);
  const previous = activity.get(key);
  const burst = currentWindow(previous?.burst, now, minute);
  const invalid = currentWindow(previous?.invalid, now, invalidWindow);
  activity.delete(key);
  if (activity.size >= 10000) activity.delete(activity.keys().next().value!);
  activity.set(key, { burst, invalid });

  const context = { endpoint, authorHash: key };
  const reset = Math.max(
    burst.count >= 60 ? burst.start + minute : 0,
    invalid.count >= 8 ? invalid.start + invalidWindow : 0,
  );
  if (reset > now) {
    const retryAfter = Math.ceil((reset - now) / 1000);
    const limited = invalid.count >= 8 ? invalid : burst;
    if (!limited.logged) {
      limited.logged = true;
      directPaymentLogger.warn('direct_request_limited', {
        ...context,
        retryAfter,
        reason: invalid.count >= 8 ? 'invalid_requests' : 'burst',
      });
    }
    const response = privateJson({ error: 'rate_limited' }, 429);
    response.headers.set('Retry-After', String(retryAfter));
    return response;
  }
  burst.count++;
  let response: NextResponse;
  try {
    response = await handle(author);
  } catch (error) {
    response = directHttpError(error);
  }
  if (response.status >= 400 && response.status < 500) {
    // Only count malformed requests, never stale quotes or editable print errors.
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => null);
    const code = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
    const reason = typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : 'other';
    if (
      response.status === 400 &&
      (reason === 'invalid_direct_request' || reason === 'quote_required')
    )
      invalid.count++;
    directPaymentLogger.info('direct_request_rejected', {
      ...context,
      reason,
      status: response.status,
      invalidCount: invalid.count,
    });
  }
  return response;
}
