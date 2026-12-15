/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { invitationPreference } from './preferences';
import { notificationFetch } from '@/lib/notification-client';

let mockDatabase: ReturnType<typeof drizzle>;
jest.mock('@/db', () => ({
  get db() {
    return mockDatabase;
  },
}));
jest.mock('@/lib/notification-client', () => ({ notificationFetch: jest.fn() }));

const target = process.env.TRUSTPILOT_TEST_DATABASE_URL;
(target ? describe : describe.skip)(
  'Trustpilot WebApp migration and permissions on disposable PostgreSQL',
  () => {
    let pool: Pool;
    const old = process.env;
    beforeAll(async () => {
      const url = new URL(target!);
      if (
        url.hostname !== '127.0.0.1' ||
        url.pathname !== '/trustpilot_test' ||
        !url.port ||
        url.port === '5432' ||
        url.search
      )
        throw Error('Use an empty loopback trustpilot_test database on a non-default port');
      pool = new Pool({ connectionString: url.href });
      mockDatabase = drizzle(pool);
      await pool.query(`
 CREATE TABLE authors(author_id uuid primary key,clerk_user_id text,email text,account_closed_at timestamptz);
 CREATE TABLE payment_reviews(author_id uuid,reason text,resolved_at timestamptz);
 CREATE TABLE stories(story_id uuid primary key,author_id uuid,features jsonb);
 CREATE TABLE story_generation_requests(story_id uuid,author_id uuid,run_id uuid,direct_order_id uuid,terminal_at timestamptz,status text,idempotency_key text);
 `);
      await pool.query(readFileSync('drizzle/0067_trustpilot_review_permissions.sql', 'utf8'));
    });
    beforeEach(() => {
      process.env = {
        ...old,
        TRUSTPILOT_INVITATIONS_ENABLED: 'true',
        TRUSTPILOT_INVITATIONS_START_AT: new Date(Date.now() - 86400000).toISOString(),
      };
      jest
        .mocked(notificationFetch)
        .mockReset()
        .mockResolvedValue(Response.json({ success: true }));
    });
    afterEach(() => {
      process.env = old;
    });
    afterAll(async () => {
      await pool?.end();
    });
    async function fixture(status = 'completed') {
      const user = randomUUID(),
        story = randomUUID();
      await pool.query(
        "insert into authors values($1,$1::uuid::text,'Example@fixture.invalid',null)",
        [user],
      );
      await pool.query("insert into stories values($1,$2,'{}')", [story, user]);
      await pool.query(
        "insert into story_generation_requests values($1,$2,gen_random_uuid(),gen_random_uuid(),now()-interval '30 minutes',$3,'direct')",
        [story, user, status],
      );
      return { user, story };
    }
    it.each(['completed', 'failed', 'blocked', 'delivery_failed'])(
      'offers a separate unchecked preference after %s',
      async (status) => {
        const { user, story } = await fixture(status);
        expect((await invitationPreference(user, randomUUID())).body).toBeNull();
        const { body } = await invitationPreference(user, story);
        expect(body).toMatchObject({ granted: false, available: true });
        expect(
          (
            await invitationPreference(
              user,
              story,
              { granted: true, revision: body!.revision },
              'example@fixture.invalid',
            )
          ).body?.granted,
        ).toBe(true);
        expect(notificationFetch).not.toHaveBeenCalled();
      },
    );
    it('serializes competing writes, permits withdrawal during pause and binds regrant to a new consent ID', async () => {
      const { user } = await fixture();
      const change = { granted: true, revision: (await invitationPreference(user)).body!.revision };
      expect(
        (await invitationPreference(user, undefined, change, 'different@fixture.invalid')).status,
      ).toBe(409);
      const results = await Promise.all([
        invitationPreference(user, undefined, change, 'example@fixture.invalid'),
        invitationPreference(user, undefined, change, 'example@fixture.invalid'),
      ]);
      expect(results.map((x) => x.status).sort()).toEqual([200, 409]);
      const saved = await pool.query(
        'select * from trustpilot_review_permissions where author_id=$1',
        [user],
      );
      expect(saved.rows).toHaveLength(1);
      const first = saved.rows[0];
      expect(first).toMatchObject({
        policy_version: 'trustpilot-v1',
        email_digest: expect.stringMatching(/^[0-9a-f]{64}$/),
        revoked_at: null,
      });
      process.env.TRUSTPILOT_INVITATIONS_ENABLED = 'false';
      const { body } = await invitationPreference(user);
      expect(body).toMatchObject({ available: false, granted: true });
      const revoked = await invitationPreference(user, undefined, {
        revision: body!.revision,
        granted: false,
      });
      expect(revoked.body?.granted).toBe(false);
      expect(notificationFetch).toHaveBeenCalledWith(
        '/internal/trustpilot/review-invitations/cancel',
        expect.objectContaining({
          body: JSON.stringify({ authorId: user, consentId: first.consent_id }),
        }),
      );
      process.env.TRUSTPILOT_INVITATIONS_ENABLED = 'true';
      await invitationPreference(
        user,
        undefined,
        {
          granted: true,
          revision: revoked.body!.revision,
        },
        'example@fixture.invalid',
      );
      expect(
        (
          await pool.query(
            'select consent_id from trustpilot_review_permissions where author_id=$1',
            [user],
          )
        ).rows[0].consent_id,
      ).not.toBe(first.consent_id);
      await pool.query("update authors set email='new@fixture.invalid' where author_id=$1", [user]);
      expect((await invitationPreference(user)).body?.granted).toBe(false);
      await pool.query("update authors set email='Example@fixture.invalid' where author_id=$1", [
        user,
      ]);
      expect((await invitationPreference(user)).body?.granted).toBe(false);
      await pool.query('update authors set account_closed_at=now() where author_id=$1', [user]);
      expect((await invitationPreference(user)).status).toBe(401);
    });
    it('closes opt-in exactly seven days after the first experience but still allows withdrawal', async () => {
      const ended = Date.parse('2026-03-26T14:00:00Z');
      const due = Date.parse('2026-04-02T14:00:00Z');
      process.env.TRUSTPILOT_INVITATIONS_START_AT = new Date(ended).toISOString();
      const { user, story } = await fixture('failed');
      await pool.query('update story_generation_requests set terminal_at=$1 where author_id=$2', [
        new Date(ended),
        user,
      ]);
      const now = jest.spyOn(Date, 'now').mockReturnValue(due - 1);
      try {
        const { body } = await invitationPreference(user, story);
        expect(body).toMatchObject({ available: true, granted: false });
        const grant = { revision: body!.revision, granted: true };
        const saved = await invitationPreference(user, story, grant, 'example@fixture.invalid');
        expect(saved.body?.granted).toBe(true);
        const evidence = await pool.query(
          'select granted_at from trustpilot_review_permissions where author_id=$1',
          [user],
        );
        expect(evidence.rows[0].granted_at.getTime()).toBe(due - 1);
        now.mockReturnValue(due);
        expect((await invitationPreference(user, story)).body).toBeNull();
        expect((await invitationPreference(user)).body).toMatchObject({
          available: false,
          granted: true,
        });
        const withdrawn = await invitationPreference(user, undefined, {
          granted: false,
          revision: saved.body!.revision,
        });
        expect(withdrawn.body).toMatchObject({ available: false, granted: false });
        expect(notificationFetch).toHaveBeenCalledTimes(1);
        expect(
          (
            await invitationPreference(
              user,
              undefined,
              {
                granted: true,
                revision: withdrawn.body!.revision,
              },
              'example@fixture.invalid',
            )
          ).status,
        ).toBe(409);
      } finally {
        now.mockRestore();
      }
    });
    it('never promotes copies, pending jobs or a later experience over a pre-launch first one', async () => {
      const { user, story } = await fixture('queued');
      expect((await invitationPreference(user)).body).toBeNull();
      await pool.query(
        "update story_generation_requests set status='completed' where author_id=$1",
        [user],
      );
      await pool.query(`update stories set features='{"isCopy":true}' where story_id=$1`, [story]);
      expect((await invitationPreference(user)).body).toBeNull();
      await pool.query("update stories set features='{}' where story_id=$1", [story]);
      await pool.query(
        "insert into story_generation_requests values($1,$2,gen_random_uuid(),gen_random_uuid(),now()-interval '5 days','failed','direct')",
        [story, user],
      );
      expect((await invitationPreference(user)).body).toBeNull();
    });
  },
);
