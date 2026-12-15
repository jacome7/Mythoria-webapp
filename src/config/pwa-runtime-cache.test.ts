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

const rules = jest.mocked(withPWAInit).mock.calls[0][0]?.workboxOptions?.runtimeCaching;
const firstRule = rules?.[0];
const publicCountRule = rules?.[1];

function matchesRule(rule: typeof firstRule, path: string, sameOrigin = true) {
  const pattern = rule?.urlPattern;
  if (typeof pattern !== 'function') throw new Error('Expected a URL matcher function');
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
  '/api/profile/trustpilot?storyId=sample',
  '/api/auth/me',
  '/api/stories/example/edit',
  '/api/stories/example/edit?revision=recent',
  '/api/stories/example/share',
])('uses a fresh network response for %s before the default API cache', (path) => {
  expect(firstRule?.handler).toBe('NetworkOnly');
  expect(firstRule?.options?.fetchOptions?.cache).toBe('no-store');
  expect(matchesRule(firstRule, path)).toBe(true);
});

it('matches only the intended same-origin account endpoints', () => {
  expect(matchesRule(firstRule, '/api/profiles')).toBe(false);
  expect(matchesRule(firstRule, '/api/auth/metadata')).toBe(false);
  expect(matchesRule(firstRule, 'https://example.test/api/profile', false)).toBe(false);
});

it('fetches the public book count directly without changing the published story list cache', () => {
  expect(publicCountRule?.handler).toBe('NetworkOnly');
  expect(matchesRule(publicCountRule, '/api/stories?action=count')).toBe(true);
  expect(matchesRule(publicCountRule, '/api/stories')).toBe(false);
  expect(matchesRule(publicCountRule, '/api/stories/example?action=count')).toBe(false);
  expect(matchesRule(publicCountRule, 'https://example.test/api/stories?action=count', false)).toBe(
    false,
  );
});
