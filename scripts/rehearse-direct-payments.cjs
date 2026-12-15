// Runs in a private in-memory database. Never reads the application's DB settings.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const {
  plan,
  apply,
  snapshotSql,
  assertDrained,
  getHeldAudioDigest,
} = require('./direct-payment-cutover.cjs');
async function main() {
  const { PGlite } = require(resolve(process.argv[2]));
  const db = new PGlite();
  try {
    await db.exec(`
 create table authors(author_id uuid primary key default gen_random_uuid(), created_at timestamptz, account_closed_at timestamptz,clerk_user_id text);
 create table stories(story_id uuid primary key,author_id uuid,published_at timestamptz);
 create table payment_orders(
   order_id uuid primary key default gen_random_uuid(), credit_bundle jsonb, status text default 'created'
 );
 create table story_generation_requests(author_id uuid,status text,terminal_at timestamptz,compensated_at timestamptz);
 create table product_generation_requests(
   run_id uuid primary key default gen_random_uuid(), author_id uuid, story_id uuid, action_type text,
   funding_source text, status text, credits_spent int, queue_reference text,
   created_at timestamptz, updated_at timestamptz, queued_at timestamptz,
   terminal_at timestamptz, compensated_at timestamptz
 );
 create table print_fulfillments(status text,credits_spent int);
 create table ai_edits(author_id uuid,action text);
 create table credit_ledger(
   id uuid primary key default gen_random_uuid(), author_id uuid, credit_event_type text, amount int,
   story_id uuid references stories(story_id) on delete set null,
   idempotency_key text, created_at timestamptz default now()
 );
 create table author_credit_balances(author_id uuid,total_credits int);
 insert into authors(created_at,clerk_user_id) select '2026-12-13'::timestamptz-make_interval(days=>case when n=2 then 30 else 31 end),'u'||n from generate_series(1,6) n;
 insert into authors(created_at,clerk_user_id) values ('2026-01-01','mock_1');
 insert into credit_ledger(author_id,credit_event_type,amount) select author_id,'initialCredit',5 from authors;
 insert into credit_ledger(author_id,credit_event_type,amount) select author_id,'creditPurchase',17 from authors where clerk_user_id='u1';
 insert into credit_ledger(author_id,credit_event_type,amount) select author_id,'imageEdit',-1 from authors where clerk_user_id='u3';
 insert into story_generation_requests(author_id,status) select author_id,'completed' from authors where clerk_user_id='u4';
 insert into stories select gen_random_uuid(),author_id,now() from authors where clerk_user_id='u5';
 insert into stories select gen_random_uuid(),author_id,null from authors where clerk_user_id in ('u3','u6');
 insert into ai_edits select author_id,'imageEdit' from authors where clerk_user_id='u3';
 insert into author_credit_balances select author_id,sum(amount) from credit_ledger group by 1;
 `);
    await db.exec(readFileSync('drizzle/0059_direct_payments.sql', 'utf8'));
    await db.exec(readFileSync('drizzle/0060_direct_payment_refunds.sql', 'utf8'));
    await db.exec(readFileSync('drizzle/0061_retire_legacy_spending.sql', 'utf8'));
    await assert.rejects(assertDrained(db), /install all credit cutover guards/);
    await db.exec(readFileSync('drizzle/0065_retired_credit_story_cleanup.sql', 'utf8'));
    const {
      rows: [{ order_id: legacyOrderId }],
    } = await db.query(
      'INSERT INTO payment_orders(credit_bundle) VALUES (\'{"credits":5}\') RETURNING order_id',
    );
    await db.exec(`
      UPDATE credit_ledger l SET story_id = s.story_id FROM stories s JOIN authors a USING(author_id)
      WHERE l.author_id = s.author_id AND a.clerk_user_id IN ('u3', 'u5');
    `);
    await db.exec("insert into print_fulfillments values ('awaiting_ticket',27)");
    await assert.rejects(assertDrained(db), /Drain/);
    await db.exec('delete from print_fulfillments');
    for (const status of ['retrying', 'publishing', 'delivery_failed']) {
      await db.query('INSERT INTO story_generation_requests(status) VALUES ($1)', [status]);
      await assert.rejects(assertDrained(db), /Drain/);
      await db.query('DELETE FROM story_generation_requests WHERE status=$1', [status]);
    }
    await db.exec(
      "INSERT INTO story_generation_requests(status, compensated_at) VALUES ('delivery_failed', now())",
    );
    await assertDrained(db);
    const at = '2026-12-13T00:00:00.000Z';
    await assertHeldAudio(db, at);
    const rows = (await db.query(snapshotSql, [at])).rows;
    const excluded = rows.filter((r) => r.mock_candidate).map((r) => r.author_id);
    assert.throws(() => plan(rows, [], at));
    assert.throws(() =>
      plan(rows, [...excluded, rows.find((r) => !r.mock_candidate).author_id], at),
    );
    assert.throws(() => plan([{ balance: 3, net: 4 }], [], at));
    const { result, summary } = plan(rows, excluded, at);
    assert.equal(summary.cents, 3600);
    assert.equal(summary.gifts, 2);
    assert.equal(summary.wallets, 5);
    for (let i = 0; i < 2; i++) {
      await db.exec('BEGIN');
      await apply(db, result);
      await db.exec('COMMIT');
    }
    await assertStoryDeletion(db);
    await assert.rejects(
      db.exec('INSERT INTO payment_orders(credit_bundle) VALUES (\'{"credits":5}\')'),
      { code: '55000' },
    );
    await db.exec(
      'INSERT INTO payment_orders(credit_bundle) VALUES (\'{"credits":0,"directProduct":"ebook"}\')',
    );
    assert.deepEqual(
      (
        await db.query(
          "UPDATE payment_orders SET status='completed' WHERE order_id=$1 RETURNING status",
          [legacyOrderId],
        )
      ).rows,
      [{ status: 'completed' }],
    );
    const { rows: totals } = await db.query(
      'SELECT sum(balance_cents)::int cents, count(*)::int wallets FROM direct_wallets',
    );
    assert.deepEqual(totals, [{ cents: 3600, wallets: 5 }]);
    const { rows: grants } = await db.query(
      'SELECT sum(free_ebooks)::int books,sum(free_image_edits)::int images,sum(free_text_edits)::int texts from direct_entitlements',
    );
    assert.deepEqual(grants, [{ books: 2, images: 5, texts: 30 }]);
    await db.exec('BEGIN');
    await assert.rejects(
      apply(
        db,
        result.map((row) => ({ ...row, cents: row.cents + 100 })),
      ),
      /changed/,
    );
    await db.exec('ROLLBACK');
    console.log(
      'Direct migration passed including held audiobook review, credit and checkout guards, repeat run, and balance reconciliation.',
    );
  } finally {
    await db.close();
  }
}

async function assertHeldAudio(db, at) {
  await db.exec(`
    BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    INSERT INTO product_generation_requests(
      author_id, story_id, action_type, funding_source, status, credits_spent, queue_reference,
      created_at, updated_at, queued_at
    )
    SELECT author_id, story_id, 'audiobook_generation', 'credits', 'running', 3,
      row_number() OVER (ORDER BY story_id)::text, '2026-09-01', '2026-09-02', '2026-09-01'
    FROM stories JOIN authors USING(author_id) WHERE clerk_user_id IN ('u3','u6');
    INSERT INTO credit_ledger(author_id, story_id, credit_event_type, amount, idempotency_key)
    SELECT author_id, story_id, 'audioBookGeneration', -3, 'product_generation:' || run_id
    FROM product_generation_requests;
    UPDATE author_credit_balances b SET total_credits=total_credits-3
    FROM product_generation_requests p WHERE b.author_id=p.author_id;
  `);
  const digest = await getHeldAudioDigest(db, at);
  assert.match(digest, /^[0-9a-f]{64}$/);
  await assertDrained(db, at, digest);
  await assert.rejects(assertDrained(db), /Drain legacy reservations/);
  await assert.rejects(assertDrained(db, at, '0'.repeat(64)), /snapshot changed/);

  for (const statement of [
    "UPDATE product_generation_requests SET queue_reference='12345'",
    "UPDATE credit_ledger SET created_at='2026-10-01' WHERE credit_event_type='audioBookGeneration'",
  ]) {
    await db.exec('SAVEPOINT held_review');
    await db.exec(statement);
    await assert.rejects(assertDrained(db, at, digest), /snapshot changed/);
    await db.exec('ROLLBACK TO held_review; RELEASE held_review');
  }
  for (const statement of [
    "UPDATE product_generation_requests SET status='queued'",
    "UPDATE product_generation_requests SET queue_reference='pending'",
    'UPDATE product_generation_requests SET compensated_at=now()',
    "UPDATE credit_ledger SET amount=-2 WHERE credit_event_type='audioBookGeneration'",
    "INSERT INTO product_generation_requests(funding_source,status) VALUES ('credits','pending')",
    `INSERT INTO credit_ledger(author_id,story_id,credit_event_type,amount,idempotency_key)
     SELECT author_id,story_id,'refund',3,'product_generation_refund:' || run_id FROM product_generation_requests`,
  ]) {
    await db.exec('SAVEPOINT held_review');
    await db.exec(statement);
    await assert.rejects(assertDrained(db, at, digest), /ineligible/);
    await db.exec('ROLLBACK TO held_review; RELEASE held_review');
  }
  for (const field of ['created_at', 'queued_at', 'updated_at']) {
    await db.exec('SAVEPOINT held_review');
    await db.query(
      `UPDATE product_generation_requests SET ${field}=$1::timestamptz - interval '45 days'`,
      [at],
    );
    await assert.rejects(assertDrained(db, at, digest), /ineligible/);
    await db.exec(`UPDATE product_generation_requests SET ${field}=now()`);
    await assert.rejects(assertDrained(db, '2100-01-01T00:00:00Z', digest), /ineligible/);
    await db.exec('ROLLBACK TO held_review; RELEASE held_review');
  }
  const { rows } = await db.query(snapshotSql, [at]);
  const exclusions = rows.filter((row) => row.mock_candidate).map((row) => row.author_id);
  const conversion = plan(rows, exclusions, at, digest);
  assert.equal(conversion.summary.heldAudioDigest, digest);
  assert.notEqual(conversion.summary.digest, plan(rows, exclusions, at).summary.digest);
  await apply(db, conversion.result);
  assert.equal(await getHeldAudioDigest(db, at), digest);
  await db.exec('ROLLBACK');
}

async function assertStoryDeletion(db) {
  const { rows: stories } = await db.query(
    `SELECT story_id, clerk_user_id FROM stories JOIN authors USING(author_id)`,
  );
  assert.equal(stories.length, 3);
  const unlinkedStory = stories.find((story) => story.clerk_user_id === 'u6');
  const linkedStories = stories.filter((story) => story !== unlinkedStory);
  const readLedger = async () => (await db.query('SELECT * FROM credit_ledger ORDER BY id')).rows;
  const readBalances = async () =>
    (await db.query('SELECT * FROM author_credit_balances ORDER BY author_id')).rows;
  const ledger = await readLedger();
  const balances = await readBalances();
  assert.equal(ledger.filter((row) => row.story_id).length, 3);

  for (const statement of [
    "INSERT INTO credit_ledger(author_id, credit_event_type, amount) SELECT author_id, 'printOrder', -1 FROM authors",
    'UPDATE credit_ledger SET story_id = NULL WHERE story_id IS NOT NULL',
    'UPDATE credit_ledger SET story_id = NULL WHERE false',
    'UPDATE credit_ledger SET amount = 0, story_id = NULL',
    'DELETE FROM credit_ledger',
    'INSERT INTO author_credit_balances VALUES (gen_random_uuid(), 0)',
    'UPDATE author_credit_balances SET total_credits = 0',
    'DELETE FROM author_credit_balances',
  ]) {
    await assert.rejects(db.exec(statement), { code: '55000' });
  }
  assert.deepEqual(await readLedger(), ledger);
  assert.deepEqual(await readBalances(), balances);

  // Exercise the row guard with a nested update against a deleted parent.
  await db.exec(`
    CREATE FUNCTION test_bad_story_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE credit_ledger SET story_id = NULL, amount = 0 WHERE story_id = OLD.story_id;
      RETURN NULL;
    END;
    $$;
    CREATE TRIGGER "000_test_bad_story_cleanup" AFTER DELETE ON stories
      FOR EACH ROW EXECUTE FUNCTION test_bad_story_cleanup();
  `);
  await assert.rejects(
    db.query('DELETE FROM stories WHERE story_id = $1', [linkedStories[0].story_id]),
    { code: '55000' },
  );
  assert.deepEqual(await readLedger(), ledger);
  await db.exec('DROP TRIGGER "000_test_bad_story_cleanup" ON stories');

  assert.equal(
    (
      await db.query('DELETE FROM stories WHERE story_id = $1 RETURNING story_id', [
        unlinkedStory.story_id,
      ])
    ).rows.length,
    1,
  );
  assert.deepEqual(await readLedger(), ledger);
  assert.equal(
    (
      await db.query(
        'DELETE FROM stories WHERE story_id IN ($1, $2) RETURNING story_id',
        linkedStories.map((story) => story.story_id),
      )
    ).rows.length,
    2,
  );
  assert.deepEqual(
    await readLedger(),
    ledger.map((row) => ({ ...row, story_id: null })),
  );
  assert.deepEqual(await readBalances(), balances);
  await assertDrained(db);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
