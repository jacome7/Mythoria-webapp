import { clerkMiddleware } from '@clerk/nextjs/server';
import createMiddleware from 'next-intl/middleware';
import { NextRequest, NextResponse } from 'next/server';
import { parseAndValidateFlightRouterState } from 'next/dist/server/app-render/parse-and-validate-flight-router-state';
import { routing } from './i18n/routing';
import { getLandingPageIntentContext } from '@/content/landing-pages';
import {
  BASE_URL,
  PUBLIC_HOST_ALIASES,
  getCanonicalRedirectPath,
  resolveFileBackedPublicSeoPath,
} from '@/lib/seo';
import { INTENT_CONTEXT_COOKIE, INTENT_CONTEXT_MAX_AGE } from '@/types/intent-context';
import {
  buildPublicRedirectSearch,
  getValidatedIntent,
  parseIntentContext,
  serializeIntentContext,
} from '@/lib/campaign-context';
import { SUPPORTED_LOCALES } from '@/config/locales';
import { resolveDynamicPublicSeoPath } from '@/lib/public-seo-resolver';
import {
  anonymousAnalyticsEnabled,
  anonymousRequestSurface,
  eligibleAnonymousDocument,
} from '@/lib/analytics/anonymous';
import { recordAnonymousDocumentRequest } from '@/db/services/anonymous-analytics';

const intlMiddleware = createMiddleware(routing);

// Return one empty 404 instead of redirecting scanners to localized pages.
// Cloud Run still records the original request for security review.
export function isScannerPath(pathname: string): boolean {
  return /^\/(?:[a-z]{2}-[a-z]{2}\/)?(?:wp-admin\/install\.php|xmlrpc\.php|php_?info\.php|actuator\/(?:env|heapdump|configprops)|db_backup\.sql\.gz|credentials\.ya?ml|\.sendgrid\/credentials|\.config\/(?:sendgrid|postmark)\/config|\.mailgun\/credentials|\.digitalocean\/config\.ya?ml)\/?$/i.test(
    pathname,
  );
}

function firstForwardedValue(value: string | null): string | null {
  return value?.split(',')[0]?.trim() || null;
}

export function getCanonicalRequestRedirect(
  req: NextRequest,
  resolvedPath?: string,
  sanitizePublicQuery = false,
): URL | null {
  const forwardedHost = firstForwardedValue(req.headers.get('x-forwarded-host'));
  const requestHost = forwardedHost || req.headers.get('host') || req.nextUrl.host;
  const hostname = requestHost.split(':')[0].toLowerCase();
  const forwardedProtocol = firstForwardedValue(req.headers.get('x-forwarded-proto'));
  const requestProtocol = forwardedProtocol || req.nextUrl.protocol.replace(':', '');
  const isPublicHost = PUBLIC_HOST_ALIASES.has(hostname);
  const canonicalPath = resolvedPath ?? getCanonicalRedirectPath(req.nextUrl.pathname);

  const source = new URL(
    `${req.nextUrl.pathname}${req.nextUrl.search}`,
    `${requestProtocol}://${requestHost}`,
  );

  const destination = new URL(source);
  if (canonicalPath) destination.pathname = canonicalPath;
  if (sanitizePublicQuery) {
    destination.search = buildPublicRedirectSearch(req.nextUrl.searchParams).toString();
  }

  if (isPublicHost) {
    const canonicalOrigin = new URL(BASE_URL);
    destination.protocol = canonicalOrigin.protocol;
    destination.hostname = canonicalOrigin.hostname;
    destination.port = canonicalOrigin.port;
  }

  return destination.toString() === source.toString() ? null : destination;
}

export function getCanonicalRedirectResponse(req: NextRequest): NextResponse | null {
  const destination = getCanonicalRequestRedirect(req);
  return destination ? NextResponse.redirect(destination, 308) : null;
}

export async function getPublicSeoResponse(req: NextRequest): Promise<NextResponse | null> {
  const fileResolution = resolveFileBackedPublicSeoPath(req.nextUrl.pathname);
  const resolution =
    fileResolution.type === 'unmatched'
      ? await resolveDynamicPublicSeoPath(req.nextUrl.pathname)
      : fileResolution;

  if (resolution.type === 'notFound') {
    return new NextResponse('Not found', {
      status: 404,
      headers: { 'Cache-Control': 'public, max-age=0, s-maxage=300' },
    });
  }

  if (resolution.type === 'unmatched') return null;

  const redirectRequired = getCanonicalRequestRedirect(req, resolution.pathname);
  if (!redirectRequired) return null;

  const destination = getCanonicalRequestRedirect(req, resolution.pathname, true);
  return NextResponse.redirect(destination ?? redirectRequired, 308);
}

export function applyPublicContextCookies(req: NextRequest, response: NextResponse): NextResponse {
  const [locale, section, slug, ...rest] = req.nextUrl.pathname.split('/').filter(Boolean);
  const isHomepage = !section;
  const isLandingPage = section === 'lp' && Boolean(slug) && rest.length === 0;
  if (!SUPPORTED_LOCALES.includes(locale) || (!isHomepage && !isLandingPage)) return response;

  // Next strips Flight headers before Proxy. Use Fetch Metadata to avoid writing
  // campaign cookies on speculative fetches. Committed client navigations persist
  // the selected intent in LandingPageIntentEntry or HomepageThemeProvider.
  const destination = req.headers.get('sec-fetch-dest');
  const mode = req.headers.get('sec-fetch-mode');
  if (
    req.method !== 'GET' ||
    (destination !== null && destination !== 'document') ||
    (mode !== null && mode !== 'navigate') ||
    req.headers.has('rsc') ||
    req.headers.has('next-router-prefetch') ||
    req.headers.has('next-router-segment-prefetch') ||
    req.headers.get('purpose') === 'prefetch' ||
    req.headers
      .get('sec-purpose')
      ?.split(';')
      .some((purpose) => purpose.trim() === 'prefetch')
  ) {
    return response;
  }

  const intent = getValidatedIntent(req.nextUrl.searchParams.get('intent'));
  const landing = isLandingPage ? getLandingPageIntentContext(locale, slug) : null;
  if (!intent && !landing) return response;

  const base = landing ?? parseIntentContext(req.cookies.get(INTENT_CONTEXT_COOKIE)?.value);
  const context = intent ? { ...base, intent } : base;
  if (!context) return response;
  response.cookies.set(INTENT_CONTEXT_COOKIE, serializeIntentContext(context), {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: INTENT_CONTEXT_MAX_AGE,
    path: '/',
  });
  return response;
}

export function rejectInvalidRouterState(req: NextRequest): NextResponse | null {
  if (req.method !== 'GET' || /^\/(?:api|trpc)(?:\/|$)/.test(req.nextUrl.pathname)) return null;

  const state = req.headers.get('next-router-state-tree');
  if (state === null) return null;

  try {
    parseAndValidateFlightRouterState(state);
    return null;
  } catch {
    console.warn(JSON.stringify({ severity: 'WARNING', message: 'Invalid router state rejected' }));
    return new NextResponse('Bad Request', {
      status: 400,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}

export const proxy = clerkMiddleware(
  async (auth, req: NextRequest, event) => {
    const pathname = req.nextUrl.pathname;

    if (isScannerPath(pathname)) {
      return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }

    // Allow service worker, manifest, and well-known assets to bypass i18n/auth so they stay at the root scope
    if (
      pathname === '/sw.js' ||
      pathname === '/api/analytics/frame' ||
      pathname.startsWith('/workbox-') ||
      pathname === '/manifest.webmanifest' ||
      pathname.startsWith('/.well-known/')
    ) {
      return NextResponse.next();
    }

    const invalidRouterState = rejectInvalidRouterState(req);
    if (invalidRouterState) return invalidRouterState;

    const publicSeoResponse = await getPublicSeoResponse(req);
    if (publicSeoResponse) return publicSeoResponse;

    const canonicalRedirect = getCanonicalRedirectResponse(req);
    if (canonicalRedirect) return canonicalRedirect;

    const countDocument = () => {
      if (
        !anonymousAnalyticsEnabled() ||
        req.method !== 'GET' ||
        !eligibleAnonymousDocument(req.headers)
      )
        return;
      const surface = anonymousRequestSurface(pathname);
      if (surface) event.waitUntil(recordAnonymousDocumentRequest(surface));
    };

    // Allow the PWA offline fallback route to remain at root without locale prefix.
    // We skip the i18n middleware so it doesn't redirect /offline -> /en-US/offline (which 404s)
    // Also allow /i/ intent detection routes to bypass both i18n and auth
    if (
      pathname === '/offline' ||
      pathname.startsWith('/r/') ||
      pathname.startsWith('/SampleBooks/') ||
      pathname.startsWith('/sample-books/') ||
      pathname.startsWith('/i/')
    ) {
      const res = NextResponse.next();
      res.headers.set('x-pathname', pathname);
      return res;
    }

    // Handle the internationalization first for root auth routes
    if (pathname === '/sign-in' || pathname === '/sign-up') {
      return intlMiddleware(req);
    }
    // Skip clerk middleware for certain routes, but keep internationalization for auth routes
    if (
      pathname.startsWith('/api/') ||
      pathname.startsWith('/portaldegestao') ||
      pathname.startsWith('/v1/') ||
      pathname.match(/^\/[a-z]{2}-[A-Z]{2}\/p\//)
    ) {
      // Only public story routes are excluded

      const publicLocale = pathname.match(/^\/([a-z]{2}-[A-Z]{2})\/p\//)?.[1];
      const forwarded = new Headers(req.headers);
      if (publicLocale && SUPPORTED_LOCALES.includes(publicLocale)) {
        forwarded.set('x-next-intl-locale', publicLocale);
        forwarded.set('x-pathname', pathname);
      }
      const response = publicLocale
        ? NextResponse.next({ request: { headers: forwarded } })
        : NextResponse.next();
      if (publicLocale) countDocument();
      response.headers.set('x-clerk-clock-skew-seconds', '600');
      return response;
    }
    // Run the internationalization middleware for non-API routes (including base /sign-in and /sign-up)
    const response = intlMiddleware(req);
    if (!response || !response.headers.has('location')) countDocument();

    // Add the pathname to headers so we can access it in the root layout
    if (response) {
      response.headers.set('x-pathname', req.nextUrl.pathname);
      return applyPublicContextCookies(req, response);
    }

    // If no response from intl middleware, create one and add the header
    const newResponse = NextResponse.next();
    newResponse.headers.set('x-pathname', req.nextUrl.pathname);
    return applyPublicContextCookies(req, newResponse);
  },
  {
    // Add clock skew tolerance to Clerk configuration
    clockSkewInMs: 600000, // 600 seconds in milliseconds
  },
);

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    '/((?!_next|manifest|[^?]*\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|mp3|m4a|wav|ogg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|txt|pdf|webmanifest|xml)).*)',
    // Always run for API routes
    '/(api|trpc)(.*)',
  ],
};
