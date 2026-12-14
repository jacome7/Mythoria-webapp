// Runs in a private in-memory database. Never reads the application's DB settings.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { plan, apply, snapshotSql, assertDrained } = require('./direct-payment-cutover.cjs');
async function main() {
  const { PGlite } = require(resolve(process.argv[2]));
  const db = new PGlite();
  try {
    await db.exec(`
 create table authors(author_id uuid primary key default gen_random_uuid(), created_at timestamptz, account_closed_at timestamptz,clerk_user_id text);
 create table stories(story_id uuid primary key,author_id uuid,published_at timestamptz);
 create table payment_orders(order_id uuid primary key);
 create table story_generation_requests(author_id uuid,status text,terminal_at timestamptz,compensated_at timestamptz);
 create table product_generation_requests(funding_source text,status text);
 create table print_fulfillments(status text,credits_spent int);
 create table ai_edits(author_id uuid,action text);
 create table credit_ledger(author_id uuid,credit_event_type text,amount int);
 create table author_credit_balances(author_id uuid,total_credits int);
 insert into authors(created_at,clerk_user_id) select '2026-12-13'::timestamptz-make_interval(days=>case when n=2 then 30 else 31 end),'u'||n from generate_series(1,6) n;
 insert into authors(created_at,clerk_user_id) values ('2026-01-01','mock_1');
 insert into credit_ledger select author_id,'initialCredit',5 from authors;
 insert into credit_ledger select author_id,'creditPurchase',17 from authors where clerk_user_id='u1';
 insert into credit_ledger select author_id,'imageEdit',-1 from authors where clerk_user_id='u3';
 insert into story_generation_requests(author_id,status) select author_id,'completed' from authors where clerk_user_id='u4';
 insert into stories select gen_random_uuid(),author_id,now() from authors where clerk_user_id='u5';
 insert into ai_edits select author_id,'imageEdit' from authors where clerk_user_id='u3';
 insert into author_credit_balances select author_id,sum(amount) from credit_ledger group by 1;
 `);
    await db.exec(readFileSync('drizzle/0059_direct_payments.sql', 'utf8'));
    await db.exec(readFileSync('drizzle/0060_direct_payment_refunds.sql', 'utf8'));
    await db.exec(readFileSync('drizzle/0061_retire_legacy_spending.sql', 'utf8'));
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
    await assert.rejects(
      db.exec("insert into credit_ledger select author_id,'printOrder',-1 from authors"),
      /retired/,
    );
    await assert.rejects(db.exec('update author_credit_balances set total_credits=0'), /retired/);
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
      'Direct migration passed including repeat run, changed-snapshot rejection and balance reconciliation.',
    );
  } finally {
    await db.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
