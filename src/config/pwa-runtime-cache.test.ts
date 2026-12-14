/** @jest-environment node */
import withPWAInit from '@ducanh2912/next-pwa';
import '../../next.config';

jest.mock('@ducanh2912/next-pwa', () => ({
  __esModule: true,
  default: jest.fn(() => (config: unknown) => config),
  runtimeCaching: [],
}));

jest.mock('next-intl/plugin', () => ({
  __esModule: true,
  default: () => (config: unknown) => config,
}));

const firstRule = jest.mocked(withPWAInit).mock.calls[0][0]?.workboxOptions?.runtimeCaching?.[0];

function matchesFirstRule(path: string, sameOrigin = true) {
  const pattern = firstRule?.urlPattern;
  if (typeof pattern !== 'function') throw new Error('Expected the direct-request rule first');
  const url = new URL(path, 'https://mythoria.pt');
  return pattern({
    url,
    sameOrigin,
    request: new Request(url),
    event: {} as Parameters<typeof pattern>[0]['event'],
  });
}

it.each([
  '/api/profile',
  '/api/profile/',
  '/api/auth/me',
  '/api/stories/example/edit',
  '/api/stories/example/edit?revision=recent',
  '/api/stories/example/share',
])('uses a fresh network response for %s before the default API cache', (path) => {
  expect(firstRule?.handler).toBe('NetworkOnly');
  expect(firstRule?.options?.fetchOptions?.cache).toBe('no-store');
  expect(matchesFirstRule(path)).toBe(true);
});

it('matches only the intended same-origin account endpoints', () => {
  expect(matchesFirstRule('/api/profiles')).toBe(false);
  expect(matchesFirstRule('/api/auth/metadata')).toBe(false);
  expect(matchesFirstRule('https://example.test/api/profile', false)).toBe(false);
});
