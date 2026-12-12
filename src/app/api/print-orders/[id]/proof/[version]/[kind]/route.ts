import { z } from 'zod';
import { SUPPORTED_LOCALES } from '@/config/locales';
import { buildAuthEntryPath } from '@/lib/auth-return';
import { printOrderPath, printOrdersPath } from '@/lib/print/order-links';
import { getPurchaserAuthorId } from '@/lib/print/purchaser-auth';
import { getPurchaserProofDownload } from '@/lib/print/purchaser-orders';
import { normalizeLocale } from '@/utils/locale-utils';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Accept' };
const proofPath = z.object({
  id: z.uuid(),
  version: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.int32().positive()),
  kind: z.enum(['interior', 'cover']),
});

function proofRedirect(location: string) {
  return new Response(null, { status: 307, headers: { ...headers, Location: location } });
}

function proofError(request: Request, id: string, status: 401 | 404 | 503, error: string) {
  if (!request.headers.get('accept')?.includes('text/html')) {
    return Response.json({ error }, { status, headers });
  }
  const requestedLocale = normalizeLocale(
    new URL(request.url).searchParams.get('locale') ?? undefined,
  );
  const locale = SUPPORTED_LOCALES.includes(requestedLocale)
    ? requestedLocale
    : normalizeLocale(SUPPORTED_LOCALES[0]);
  const location = z.uuid().safeParse(id).success
    ? printOrderPath(locale, id, status !== 401)
    : printOrdersPath(locale);
  return proofRedirect(
    status === 401
      ? `${buildAuthEntryPath(locale, 'sign-in', location)}&auth_mode=sign-in`
      : location,
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; version: string; kind: string }> },
) {
  const segments = await params;
  try {
    const authorId = await getPurchaserAuthorId();
    if (!authorId) return proofError(request, segments.id, 401, 'Unauthorized');

    const unavailable = () => proofError(request, segments.id, 404, 'Proof not found');
    const path = proofPath.safeParse(segments);
    if (!path.success) return unavailable();

    const { id, version, kind } = path.data;
    const url = await getPurchaserProofDownload(authorId, id, version, kind);
    if (!url) return unavailable();

    return proofRedirect(url);
  } catch {
    return proofError(request, segments.id, 503, 'Proof currently unavailable');
  }
}
