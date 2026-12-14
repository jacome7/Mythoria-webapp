import type { NextRequest } from 'next/server';
import { createLogger, format, transports } from 'winston';
import { ZodError } from 'zod';
import { getCurrentAuthor } from '@/lib/auth';
import { privateJson } from '@/lib/referrals/http';
import { ReferralError } from '@/lib/referrals/policy';
import { DirectPaymentError } from './flags';

export const directPaymentLogger = createLogger({
  defaultMeta: { service: 'mythoria-webapp', component: 'direct-payments' },
  format: format.combine(format.timestamp(), format.json()),
  transports: [new transports.Console()],
});

export async function requireDirectAuthor() {
  const author = await getCurrentAuthor();
  if (!author) throw new DirectPaymentError('auth_required', 401);
  return author;
}

export function directHttpError(error: unknown) {
  if (error instanceof DirectPaymentError || error instanceof ReferralError) {
    return privateJson({ error: error.code }, error.status);
  }
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return privateJson({ error: 'invalid_direct_request' }, 400);
  }
  directPaymentLogger.error('direct_request_failed', {
    type: error instanceof Error ? error.name : 'unknown',
  });
  return privateJson({ error: 'direct_payment_unavailable' }, 503);
}

export function directReturnUrl(request: NextRequest, path: string) {
  const base = process.env.NEXT_PUBLIC_BASE_URL || request.nextUrl.origin;
  const origin = new URL(base).origin;
  if (!path.startsWith('/') || path.startsWith('//') || /[\\\r\n]/.test(path)) {
    throw new DirectPaymentError('invalid_return_path', 400);
  }
  const url = new URL(path, origin);
  if (url.origin !== origin || url.username || url.password) {
    throw new DirectPaymentError('invalid_return_path', 400);
  }
  return url.href;
}
