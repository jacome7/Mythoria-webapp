import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import withPWAInit, { runtimeCaching } from '@ducanh2912/next-pwa';
import publicAssetAliases from './public-asset-aliases.json';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const withPWA = withPWAInit({
  dest: 'public',
  cacheOnFrontEndNav: true,
  // Keep page caching and the offline fallback, but skip the entry worker's
  // HTML asset scan. It can prefetch Next Image URLs with literal &amp; parameters.
  aggressiveFrontEndNavCaching: false,
  reloadOnOnline: true,
  disable: process.env.NODE_ENV === 'development',
  workboxOptions: {
    disableDevLogs: true,
    runtimeCaching: [
      {
        // Account data and access-controlled stories must be checked on every request.
        urlPattern: ({ sameOrigin, url }) =>
          sameOrigin &&
          (/^\/api\/(profile(?:\/trustpilot)?|auth\/me)\/?$/.test(url.pathname) ||
            /^\/api\/stories\/[^/]+\/(premium\/|(chapters|edit|share)\/?$)/.test(url.pathname) ||
            (url.searchParams.has('runId') &&
              /^\/api\/(stories|p)\/[^/]+\/audio\/[^/]+$/.test(url.pathname)) ||
            /^\/(?:api|[a-z]{2}-[A-Z]{2})\/print-orders(?:\/|$)/.test(url.pathname) ||
            url.pathname.startsWith('/api/print-requests/story/') ||
            url.pathname.startsWith('/api/share/') ||
            /^\/api\/p\/[^/]+$/.test(url.pathname)),
        handler: 'NetworkOnly',
        options: { fetchOptions: { cache: 'no-store' } },
      },
      {
        // The public book total has a short server cache and is hidden when offline.
        urlPattern: ({ sameOrigin, url }) =>
          sameOrigin &&
          /^\/api\/stories\/?$/.test(url.pathname) &&
          url.searchParams.get('action') === 'count',
        handler: 'NetworkOnly',
      },
      {
        urlPattern: ({ url }) =>
          url.hostname === 'storage.googleapis.com' &&
          /^\/[^/]+\/print-orders\//.test(url.pathname),
        handler: 'NetworkOnly',
      },
      ...runtimeCaching,
    ],
    // Ensure offline route is always precached (avoids bad-precaching-response if auto detection fails)
    additionalManifestEntries: [
      { url: '/offline', revision: process.env.npm_package_version || '1' },
    ],
  },
  fallbacks: {
    document: '/offline',
  },
});

const nextConfig: NextConfig = {
  // Allow LAN browser access to dev-only resources such as webpack HMR.
  allowedDevOrigins: ['192.168.1.10', '1195-2001-818-c3da-6b00-8500-3cfd-8e78-7dc3.ngrok-free.app'],
  // Enable standalone output for better Docker performance
  output: 'standalone',
  // Google Cloud clients rely on native Node.js/gRPC runtime behavior. Keeping
  // them external prevents Next's server bundler from inlining grpc/protobuf internals.
  serverExternalPackages: [
    '@google-cloud/pubsub',
    '@google-cloud/storage',
    'google-gax',
    '@grpc/grpc-js',
    '@grpc/proto-loader',
  ],
  async headers() {
    return [{ source: '/:path*', headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }] }];
  },
  async rewrites() {
    return Object.entries(publicAssetAliases).map(([source, destination]) => ({
      source,
      destination,
    }));
  },
  async redirects() {
    return [
      {
        source: '/:locale(en-US|pt-PT|es-ES|fr-FR|de-DE)/stories',
        destination: '/:locale/my-stories',
        permanent: false,
      },
      {
        source: '/assets/og/mythoria_:language(en|pt).jpg',
        destination: '/Mythoria-logo-white-512x336.jpg',
        permanent: false,
      },
      {
        source: '/apple-touch-icon-precomposed.png',
        destination: '/apple-touch-icon.png',
        permanent: true,
      },
    ];
  },
  // Canonical URL normalization is handled in middleware so locale casing and
  // trailing slashes collapse into a single redirect.
  skipTrailingSlashRedirect: true,
  // Validate the original router state header before Next.js renders the page.
  skipProxyUrlNormalize: true,
  // Image configuration to allow external images
  images: {
    remotePatterns: [
      // Mythoria site images
      {
        protocol: 'https',
        hostname: 'mythoria.pt',
        pathname: '/**',
      },
      // Google Cloud Storage bucket for generated stories
      {
        protocol: 'https',
        hostname: 'storage.googleapis.com',
        pathname: '/mythoria-generated-stories/**',
      },
      // Google Cloud Storage bucket for public assets
      {
        protocol: 'https',
        hostname: 'storage.googleapis.com',
        pathname: '/mythoria-public/**',
      },
      // ElevenLabs CDN
      {
        protocol: 'https',
        hostname: 'eleven-public-cdn.elevenlabs.io',
        pathname: '/**',
      },
    ],
  },

  // Other existing configurations...
  experimental: {
    // Allow the legacy Base64 envelope for a 16 MiB story input. New clients upload binary.
    proxyClientMaxBodySize: '22mb',
    // Enable optimizations - expanded for better tree shaking
    optimizePackageImports: [
      '@clerk/nextjs',
      'next-intl',
      'react-icons',
      'react-icons/fa',
      'react-icons/md',
      'lucide-react',
      'daisyui',
      'drizzle-orm',
      'react-type-animation',
    ],
  },
  // Keep webpack config minimal; avoid overriding Next.js optimization to prevent chunk/runtime issues
  webpack: (config) => {
    // Keep aliasing minimal; no VertexAI alias required anymore
    config.resolve.alias = {
      ...config.resolve.alias,
      // Force using userland punycode implementation instead of deprecated Node builtin
      punycode: require.resolve('punycode/'),
    };
    // Note: Node's internal loader may emit DEP0040 before webpack aliasing takes effect
    // during Next build (some Next scripts reference the builtin early). This alias prevents
    // your application code from pulling the deprecated builtin at runtime, but cannot fully
    // silence early bootstrap warnings in Node 22.
    return config;
  },
};

export default withPWA(withNextIntl(nextConfig));
