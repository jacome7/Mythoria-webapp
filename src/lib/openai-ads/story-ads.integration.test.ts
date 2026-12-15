/** @jest-environment node */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { adConversionOutbox } from '@/db/schema';
import { type OpenAiCapiEvent, type OpenAiCapiResult } from './capi';
import { conversions } from './events';
import { sha256HexNode } from './hashing.server';
import { deliverAdConversions, enqueueAdConversion, fanOutAdConversions } from './outbox';
import { captureStoryAdsEvidence } from './story-evidence';

const databaseUrl = process.env.STORY_ADS_TEST_DATABASE_URL;
if (databaseUrl) {
  const url = new URL(databaseUrl);
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.pathname !== '/mythoria_story_ads_test' ||
    url.search ||
    url.hash
  )
    throw new Error('Story Ads integration tests require a dedicated loopback PostgreSQL database');
}

const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : undefined;
const mockDb = pool ? drizzle(pool) : undefined;
const mockSend = jest.fn<Promise<OpenAiCapiResult>, [OpenAiCapiEvent[]]>();
jest.mock('@/db', () => ({
  get db() {
    return mockDb;
  },
}));
jest.mock('./capi', () => ({
  adStart: () => new Date(0),
  isOpenAiCapiConfigured: () => true,
  sendOpenAiEvents: (events: OpenAiCapiEvent[]) => mockSend(events),
}));

const authorId = '00000000-0000-4000-8000-000000000001';
const attributionId = '00000000-0000-4000-8000-000000000002';
const runId = '00000000-0000-4000-8000-000000000003';
const consent = {
  analyticsStorage: 'granted',
  adUserData: 'granted',
  adPersonalization: 'denied',
} as const;
const oppref = 'synthetic-click';

(pool && mockDb ? describe : describe.skip)('generation conversion on isolated PostgreSQL', () => {
  const db = mockDb!;
  const sql = (statement: string, values: unknown[] = []) => pool!.query(statement, values);
  const completionRow = async () =>
    (await db.select().from(adConversionOutbox)).find(
      (row) => row.dedupeName === 'story_generated',
    );

  beforeAll(async () => {
    await sql(`
      CREATE TABLE authors (
        author_id uuid PRIMARY KEY, clerk_user_id text, account_closed_at timestamptz,
        email text, mobile_phone text, display_name text, country_of_origin text
      );
      CREATE TABLE analytics_attributions (
        attribution_id uuid PRIMARY KEY, author_id uuid, client_id text, session_id bigint, consent jsonb,
        consent_version integer, consent_choice_at timestamptz, expires_at timestamptz, revoked_at timestamptz,
        advertising_revoked_at timestamptz, created_at timestamptz, latest_attribution_at timestamptz,
        oppref text, oppref_captured_at timestamptz
      );
      CREATE TABLE story_generation_requests (
        run_id uuid PRIMARY KEY, author_id uuid, attribution_id uuid, client_id text, session_id bigint,
        status text, consent jsonb, compensated_at timestamptz, created_at timestamptz DEFAULT now()
      );
      CREATE TABLE analytics_outbox (
        outbox_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), dedupe_key text UNIQUE,
        event_name text, author_id uuid, attribution_id uuid, client_id text, session_id bigint,
        consent jsonb, occurred_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now()
      );
      CREATE TABLE ad_conversion_outbox (
        outbox_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), destination text, event_id text, event_type text,
        custom_event_name text, dedupe_name text, source_outbox_id uuid, author_id uuid, data jsonb, ad_context jsonb,
        -- Make new jobs immediately eligible even when the database clock is ahead of the worker.
        occurred_at timestamptz DEFAULT now(), available_at timestamptz DEFAULT (now() - interval '1 minute'),
        attempts integer DEFAULT 0,
        claim_token uuid, claimed_at timestamptz, delivered_at timestamptz, skipped_at timestamptz, last_error text,
        created_at timestamptz DEFAULT now(), UNIQUE(destination, dedupe_name, event_id)
      );
    `);
    await sql(readFileSync(join(process.cwd(), 'drizzle', '0064_story_ads_evidence.sql'), 'utf8'));
  });
  afterAll(() => pool!.end());

  async function acceptRequest() {
    const now = new Date();
    const grantedAt = new Date(now.getTime() - 3_600_000);
    const sessionId = Math.floor(grantedAt.getTime() / 1000);
    await sql('INSERT INTO authors (author_id, clerk_user_id) VALUES ($1, $2)', [
      authorId,
      'user_synthetic',
    ]);
    await sql(
      `INSERT INTO analytics_attributions (
      attribution_id, author_id, client_id, session_id, consent, consent_version, consent_choice_at,
      created_at, expires_at, oppref, oppref_captured_at
    ) VALUES ($1, $2, '123.456', $3, $4, 3, $5, $5, $5::timestamptz + interval '30 days', $6, $5)`,
      [attributionId, authorId, sessionId, consent, grantedAt, oppref],
    );
    const adContext = {
      adConsent: 'granted' as const,
      oppref,
      capturedAt: now.toISOString(),
      sourceUrl: 'https://mythoria.pt/',
    };
    const evidence = await db.transaction((tx) =>
      captureStoryAdsEvidence(tx, {
        attributionId,
        authorId,
        clientId: '123.456',
        sessionId,
        consent,
        consentVersion: 3,
        consentGrantedAt: grantedAt,
        adContext,
      }),
    );
    expect(evidence?.opprefHash).toBe(sha256HexNode(oppref));
    expect(evidence?.opprefExpiresAt).toBe(
      new Date(grantedAt.getTime() + 30 * 24 * 60 * 60_000).toISOString(),
    );
    expect(JSON.stringify(evidence)).not.toContain(oppref);
    await sql(
      `INSERT INTO story_generation_requests (
      run_id, author_id, attribution_id, client_id, session_id, status, consent, story_ads_evidence
    ) VALUES ($1, $2, $3, '123.456', $4, 'published', $5, $6)`,
      [runId, authorId, attributionId, sessionId, consent, evidence],
    );
    await sql(
      `INSERT INTO analytics_outbox (dedupe_key, event_name, author_id, attribution_id, client_id, session_id, consent)
      VALUES ($1, 'story_generation_requested', $2, $3, '123.456', $4, $5)`,
      [`story:${runId}:requested`, authorId, attributionId, sessionId, consent],
    );
    await enqueueAdConversion(db, {
      conversion: conversions.storyLead(runId),
      occurredAt: now,
      availableAt: now,
      authorId,
      adContext,
    });
  }

  async function complete(status: 'completed' | 'failed') {
    await sql('UPDATE story_generation_requests SET status = $1 WHERE run_id = $2', [
      status,
      runId,
    ]);
    const name = `story_generation_${status}`;
    await sql(
      `INSERT INTO analytics_outbox (dedupe_key, event_name, author_id, attribution_id, client_id, session_id, consent, occurred_at)
      SELECT $1, $2, author_id, attribution_id, client_id, session_id, consent, $4
      FROM story_generation_requests WHERE run_id = $3`,
      [`${name}:${runId}`, name, runId, new Date()],
    );
  }

  beforeEach(async () => {
    mockSend.mockReset().mockResolvedValue({ ok: true });
    await sql(
      'TRUNCATE authors, analytics_attributions, story_generation_requests, analytics_outbox, ad_conversion_outbox',
    );
    await acceptRequest();
  });

  it.each([true, false])(
    'delivers one eligible completion with lead cleanup first = %p',
    async (leadFirst) => {
      if (leadFirst) {
        expect(await deliverAdConversions()).toMatchObject({ delivered: 1 });
        expect((await db.select().from(adConversionOutbox))[0].adContext).toBeNull();
      }
      await complete('completed');
      expect(await fanOutAdConversions()).toEqual({ created: 1 });
      expect(await fanOutAdConversions()).toEqual({ created: 0 });
      expect(await deliverAdConversions()).toMatchObject({ delivered: leadFirst ? 1 : 2 });
      expect(await deliverAdConversions()).toMatchObject({ delivered: 0 });
      const conversions = mockSend.mock.calls.flatMap(([events]) => events);
      const completions = conversions.filter(
        (event) => event.custom_event_name === 'story_generated',
      );
      expect(completions).toHaveLength(1);
      expect(completions[0]).toMatchObject({
        id: sha256HexNode(`mythoria:ads:story_generated_${runId}`),
        source_url: 'https://mythoria.pt/',
        oppref,
        user: { external_ids_sha256: [sha256HexNode('user_synthetic')] },
      });
      expect(
        (await sql('SELECT story_ads_evidence FROM story_generation_requests')).rows[0]
          .story_ads_evidence,
      ).toBeNull();
    },
  );

  it('rechecks withdrawal after materialization and before transport', async () => {
    await deliverAdConversions();
    mockSend.mockClear();
    await complete('completed');
    await fanOutAdConversions();
    await sql('UPDATE analytics_attributions SET advertising_revoked_at = now()');
    expect(await deliverAdConversions()).toMatchObject({ skipped: 1 });
    expect(mockSend).not.toHaveBeenCalled();
    expect(await completionRow()).toMatchObject({
      lastError: 'story_ad_evidence_revoked',
      adContext: null,
    });
  });

  it('rejects expired evidence even when its receipt was refreshed', async () => {
    await deliverAdConversions();
    mockSend.mockClear();
    await sql(`UPDATE story_generation_requests SET story_ads_evidence =
      jsonb_set(story_ads_evidence, '{expiresAt}', to_jsonb(now() - interval '1 minute'))`);
    await complete('completed');
    await fanOutAdConversions();
    expect(await completionRow()).toMatchObject({
      lastError: 'story_ad_evidence_expired',
      adContext: null,
    });
    expect(await deliverAdConversions()).toMatchObject({ delivered: 0 });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'omits an expired click even after the same reference is refreshed (expiry before completion = %p)',
    async (beforeCompletion) => {
      await deliverAdConversions();
      mockSend.mockClear();
      if (beforeCompletion) {
        await sql(`UPDATE story_generation_requests SET story_ads_evidence =
        jsonb_set(story_ads_evidence, '{opprefExpiresAt}', to_jsonb(now() - interval '1 minute'))`);
      }
      await sql(
        `UPDATE analytics_attributions SET oppref_captured_at = now(), expires_at = now() + interval '30 days'`,
      );
      await complete('completed');
      await fanOutAdConversions();
      if (beforeCompletion) {
        expect((await completionRow())?.adContext?.storyEvidence?.opprefHash).toBeUndefined();
      } else {
        await sql(`UPDATE ad_conversion_outbox SET ad_context =
        jsonb_set(ad_context, '{storyEvidence,opprefExpiresAt}', to_jsonb(now() - interval '1 minute'))
        WHERE dedupe_name = 'story_generated'`);
      }
      expect(await deliverAdConversions()).toMatchObject({ delivered: 1 });
      const sent = mockSend.mock.calls.flatMap(([events]) => events);
      expect(sent).toHaveLength(1);
      expect(sent[0].oppref).toBeUndefined();
    },
  );

  it.each([
    ['new grant', 'consent_choice_at = now()'],
    ['different session', 'session_id = session_id + 1'],
  ])('does not replace the original session or grant at dispatch (%s)', async (_label, change) => {
    await deliverAdConversions();
    mockSend.mockClear();
    await complete('completed');
    await fanOutAdConversions();
    await sql(`UPDATE analytics_attributions SET ${change}`);
    expect(await deliverAdConversions()).toMatchObject({ skipped: 1 });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('retries with the same vendor ID and never substitutes a later click', async () => {
    await deliverAdConversions();
    mockSend.mockClear();
    await complete('completed');
    await fanOutAdConversions();
    await sql(`UPDATE analytics_attributions SET oppref = 'a-later-click'`);
    mockSend.mockResolvedValueOnce({
      ok: false,
      status: 503,
      retryable: true,
      error: 'synthetic diagnostic echo',
    });
    expect(await deliverAdConversions()).toMatchObject({ failed: 1 });
    expect(await completionRow()).toMatchObject({ attempts: 1, lastError: 'story_ad_http_503' });
    await sql(
      `UPDATE ad_conversion_outbox SET available_at = now() - interval '1 minute' WHERE dedupe_name = 'story_generated'`,
    );
    expect(await deliverAdConversions()).toMatchObject({ delivered: 1 });
    expect(await completionRow()).toMatchObject({ attempts: 2, adContext: null });
    const sent = mockSend.mock.calls.flatMap(([events]) => events);
    expect(sent).toHaveLength(2);
    expect(sent[0].id).toBe(sent[1].id);
    expect(sent.every((event) => event.oppref === undefined)).toBe(true);
  });

  it('clears evidence from a failed run and materializes no completion', async () => {
    await complete('failed');
    expect(await fanOutAdConversions()).toEqual({ created: 0 });
    expect(
      (await sql('SELECT story_ads_evidence FROM story_generation_requests')).rows[0]
        .story_ads_evidence,
    ).toBeNull();
  });
});
