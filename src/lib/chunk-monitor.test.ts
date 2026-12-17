import { chunkPath, canReload } from './chunk-monitor';

it('accepts only local build assets and strips query strings', () => {
  const origin = 'https://example.org';
  expect(chunkPath('/_next/static/chunks/a-b.js?secret=1', origin)).toBe(
    '/_next/static/chunks/a-b.js',
  );
  expect(chunkPath('https://other.org/_next/static/chunks/a.css', origin)).toBeNull();
  expect(chunkPath('/api/account', origin)).toBeNull();
});
it('limits recovery to clean home URLs', () => {
  const home = { pathname: '/pt-PT', search: '', hash: '' };
  expect(canReload(home)).toBe(true);
  expect(canReload({ ...home, pathname: '/pt-PT/stories' })).toBe(false);
  expect(canReload({ ...home, search: '?payment=1' })).toBe(false);
});
