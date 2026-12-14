import { findRecoverableSelfPrintOrder, selfPrintFilesSchema } from './self-print-downloads';

const mockQuery = jest.fn();
jest.mock('@/db', () => {
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/pg-proxy')>('drizzle-orm/pg-proxy');
  return { db: drizzle((...args) => mockQuery(...args)) };
});

it('allows a previously restored ready order only while its capture remains available', async () => {
  mockQuery.mockResolvedValueOnce({ rows: [['The little hare', null, 'ready', null]] });
  await expect(findRecoverableSelfPrintOrder('purchaser', 'story', 'order')).resolves.toEqual({
    storyTitle: 'The little hare',
    actionId: null,
    status: 'ready',
    dispatchStatus: null,
  });
  const [sql, params] = mockQuery.mock.calls[0];
  expect(sql).not.toContain('"restored_at"');
  expect(sql).toContain('"direct_orders"."captured_at" is not null');
  expect(sql).toContain('"direct_orders"."expires_at" >');
  expect(sql).toContain('not exists');
  expect(params).toEqual(
    expect.arrayContaining([
      'purchaser',
      'story',
      'order',
      'self_print',
      'ready',
      'pending',
      'requires_action',
      'succeeded',
    ]),
  );
});

it('only accepts a signed generation-bound cover and interior pair from Cloud Storage', () => {
  const base = 'https://storage.googleapis.com/private/';
  const href = (part: string) => `${base}${part}.pdf?generation=42&X-Goog-Signature=abc`;
  const files = [
    { part: 'cover', href: href('cover') },
    { part: 'interior', href: href('interior') },
  ];
  expect(selfPrintFilesSchema.safeParse(files).success).toBe(true);
  expect(selfPrintFilesSchema.safeParse([files[0], files[0]]).success).toBe(false);
  expect(
    selfPrintFilesSchema.safeParse([
      files[0],
      { part: 'interior', href: href('interior').replace('storage.googleapis.com', 'other.test') },
    ]).success,
  ).toBe(false);
});
