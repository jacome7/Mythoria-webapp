/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import { authors, chapters, stories, storyGenerationRequests } from '../schema';
import { storyService } from '../services';

let mockDatabase: NodePgDatabase;
jest.mock('../index', () => ({
  get db() {
    return mockDatabase;
  },
}));

// Create an empty mythoria_book_count_test database on a disposable PostgreSQL cluster
// bound to 127.0.0.1 on a non-default port. Push the WebApp Drizzle schema to that database
// with the isolated DB_* settings, then set BOOK_COUNT_TEST_DATABASE_URL to its URL.
// Run npm test -- --runInBand src/db/services/completed-book-count.integration.test.ts.
const databaseUrl = process.env.BOOK_COUNT_TEST_DATABASE_URL;

type BookFixture = {
  story?: Partial<typeof stories.$inferInsert>;
  requests?: Partial<typeof storyGenerationRequests.$inferInsert>[];
  chapterNumbers?: number[];
};

const authorId = randomUUID();
const otherAuthorId = randomUUID();
const clerkFixtureId = randomUUID();
const reservedFixtureId = randomUUID();
const premiumBook = {
  type: 'premium_children',
  version: 1,
  state: 'published',
  ownerId: authorId,
  revision: randomUUID(),
  manifest: {
    key: 'an-immutable-manifest.json',
    generation: '1700000000000000',
    sha256: 'a'.repeat(64),
    bytes: 42,
  },
};
const finishedLegacyStory = {
  storyGenerationCompletedPercentage: 100,
  chapterCount: 2,
  coverUri: 'cover.webp',
};

(databaseUrl ? describe : describe.skip)('public book count on isolated PostgreSQL', () => {
  let client: Client;
  let inTransaction = false;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/mythoria_book_count_test' ||
      !url.port ||
      url.port === '5432' ||
      url.search ||
      url.hash
    ) {
      throw new Error(
        'Use an empty loopback mythoria_book_count_test database on a non-default port',
      );
    }

    client = new Client({ connectionString: url.href });
    await client.connect();
    const { rows } = await client.query<{ occupied: boolean }>(
      'select exists (select from authors) or exists (select from stories) as occupied',
    );
    if (rows[0].occupied) throw new Error('The dedicated book count test database must be empty');
    mockDatabase = drizzle(client);
  });

  beforeEach(async () => {
    await client.query('begin');
    inTransaction = true;
    await mockDatabase.insert(authors).values(
      [
        [authorId, 'reader@counter-example.com'],
        [otherAuthorId, 'other-reader@counter-example.com'],
        [clerkFixtureId, 'READER+CLERK_TEST@counter-example.com'],
        [reservedFixtureId, 'reader@fixture.invalid'],
      ].map(([authorId, email]) => ({
        authorId,
        email,
        clerkUserId: authorId,
        displayName: 'Reader',
      })),
    );
  });

  afterEach(async () => {
    if (inTransaction) {
      await client.query('rollback');
      inTransaction = false;
    }
  });

  afterAll(() => client?.end());

  async function insertBook({ story, requests = [], chapterNumbers = [] }: BookFixture) {
    const storyId = randomUUID();
    const ownerId = story?.authorId ?? authorId;
    await mockDatabase.insert(stories).values({
      storyId,
      authorId: ownerId,
      title: 'Book counter fixture',
      status: 'published',
      ...story,
    });
    if (requests.length) {
      await mockDatabase.insert(storyGenerationRequests).values(
        requests.map((fields) => ({
          storyId,
          authorId: ownerId,
          runId: randomUUID(),
          idempotencyKey: randomUUID(),
          creditsSpent: 0,
          status: 'completed',
          terminalAt: new Date(),
          ...fields,
        })),
      );
    }
    if (chapterNumbers.length) {
      await mockDatabase.insert(chapters).values(
        chapterNumbers.map((chapterNumber, index) => ({
          storyId,
          authorId: ownerId,
          chapterNumber,
          version: index + 1,
          title: 'Chapter',
          htmlContent: '<p>The reader has actual prose.</p>',
        })),
      );
    }
  }

  it('returns zero for an empty collection', async () => {
    await expect(storyService.getTotalStoriesCount()).resolves.toBe(0);
  });

  it('counts each free and paid book once across successful and failed regenerations', async () => {
    await insertBook({ requests: [{}, {}] });
    await insertBook({
      story: { status: 'draft', storyGenerationStatus: 'failed' },
      requests: [{ creditsSpent: 10 }, { status: 'failed' }],
    });
    await expect(storyService.getTotalStoriesCount()).resolves.toBe(2);
  });

  it.each(['temporary', 'draft', 'writing', 'published', null] as const)(
    'counts a generated story with current status %s',
    async (status) => {
      await insertBook({ story: { status, isPublic: false }, requests: [{}] });
      await expect(storyService.getTotalStoriesCount()).resolves.toBe(1);
    },
  );

  const eligible: [reason: string, book: BookFixture][] = [
    [
      'explicit legacy completion',
      { story: { status: 'draft', storyGenerationStatus: 'completed' } },
    ],
    [
      'legacy completion with complete chapters',
      { story: finishedLegacyStory, chapterNumbers: [1, 1, 2] },
    ],
    [
      'a completed premium edition',
      { story: { status: 'draft', features: { premiumBook } }, requests: [{}] },
    ],
    ['a premium edition predating recorded requests', { story: { features: { premiumBook } } }],
  ];
  it.each(eligible)('counts %s', async (_reason, book) => {
    await insertBook(book);
    await expect(storyService.getTotalStoriesCount()).resolves.toBe(1);
  });

  const excluded: [reason: string, book: BookFixture][] = [
    ['a never-generated draft', { story: { status: 'draft' } }],
    ['a never-generated temporary story', { story: { status: 'temporary' } }],
    ['a failed run', { requests: [{ status: 'failed' }] }],
    ['a compensated run', { requests: [{ compensatedAt: new Date() }] }],
    ['a queue-published request', { requests: [{ status: 'published', terminalAt: null }] }],
    ['a request without terminal evidence', { requests: [{ terminalAt: null }] }],
    ['a request attributed to another author', { requests: [{ authorId: otherAuthorId }] }],
    ['a conventional copy', { story: { features: { isCopy: true } }, requests: [{}] }],
    ['a Clerk fixture', { story: { authorId: clerkFixtureId }, requests: [{}] }],
    ['a reserved fixture address', { story: { authorId: reservedFixtureId }, requests: [{}] }],
    [
      'a public story without completion evidence',
      { story: { isPublic: true, publishedAt: new Date() } },
    ],
    ['a legacy story missing a chapter', { story: finishedLegacyStory, chapterNumbers: [1, 1] }],
    [
      'a failed modern run with saved chapters',
      { story: finishedLegacyStory, chapterNumbers: [1, 2], requests: [{ status: 'failed' }] },
    ],
    [
      'a premium edition with only a failed run',
      { story: { features: { premiumBook } }, requests: [{ status: 'failed' }] },
    ],
    ['a premium copy', { story: { features: { premiumBook, isCopy: true } }, requests: [{}] }],
    [
      'an imported reading proof',
      {
        story: { features: { premiumBook: { ...premiumBook, readingProof: true } } },
        requests: [{}],
      },
    ],
    [
      'a queued premium marker',
      { story: { features: { premiumBook: { ...premiumBook, state: 'queued' } } }, requests: [{}] },
    ],
    [
      'a premium marker without its manifest',
      {
        story: { features: { premiumBook: { ...premiumBook, manifest: undefined } } },
        requests: [{}],
      },
    ],
  ];
  it.each(excluded)('excludes %s', async (_reason, book) => {
    await insertBook(book);
    await expect(storyService.getTotalStoriesCount()).resolves.toBe(0);
  });
});
