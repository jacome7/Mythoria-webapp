// Read only unless explicitly pinned to a reviewed cutover, backup and full snapshot digest.
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');

const snapshotSql = `
WITH ledger AS (
 SELECT author_id,sum(amount) AS net,count(*) FILTER(WHERE credit_event_type='initialCredit') AS grants,
 sum(amount) FILTER(WHERE credit_event_type='initialCredit') AS initial,
 bool_or(amount<0 OR credit_event_type='eBookGeneration') AS used
 FROM credit_ledger GROUP BY author_id
), edits AS (
 SELECT author_id,count(*) FILTER(WHERE action='imageEdit') images, count(*) FILTER(WHERE action='textEdit') texts FROM ai_edits GROUP BY author_id
)
SELECT a.author_id, a.clerk_user_id ~* '^mock' AS mock_candidate, a.account_closed_at IS NOT NULL AS closed,
 coalesce(b.total_credits,0) balance, coalesce(l.net,0)::integer net,
 coalesce(a.created_at < $1::timestamptz - interval '30 days' AND l.grants=1 AND l.initial=5 AND NOT l.used
 AND NOT EXISTS(SELECT 1 FROM story_generation_requests r WHERE r.author_id=a.author_id AND r.status='completed')
 AND NOT EXISTS(SELECT 1 FROM stories s WHERE s.author_id=a.author_id AND s.published_at IS NOT NULL),false) gift,
 greatest(0,1-coalesce(e.images,0))::int images,greatest(0,5-coalesce(e.texts,0))::int texts
 FROM authors a LEFT JOIN ledger l USING(author_id) LEFT JOIN author_credit_balances b USING(author_id)
 LEFT JOIN edits e USING(author_id) ORDER BY a.author_id`;

function plan(rows, excluded, asOf, heldAudioDigest) {
  const result = [],
    reviewed = new Set(excluded);
  if (reviewed.size !== excluded.length) throw Error('Duplicate exclusions');
  let excludedCredits = 0;
  for (const row of rows) {
    if (row.balance !== row.net || row.balance < 0)
      throw Error('Legacy account does not reconcile');
    if (reviewed.delete(row.author_id)) {
      if (!row.mock_candidate) throw Error('Non-test account on exclusion list');
      excludedCredits += row.balance;
      continue;
    }
    if (row.mock_candidate) throw Error('Review all mock candidates before cutover');
    if (row.closed && row.balance) throw Error('Closed account with funds requires review');
    if (row.closed) continue;
    const gift = Number(row.gift);
    const cents = (row.balance - gift * 5) * 100;
    if (!Number.isSafeInteger(cents) || cents < 0 || cents > 2147483647)
      throw Error('Invalid migration amount');
    result.push({ author_id: row.author_id, cents, gift, images: row.images, texts: row.texts });
  }
  if (reviewed.size) throw Error('Unmatched exclusions');
  const approval = [asOf, rows, excluded.slice().sort()];
  if (heldAudioDigest) approval.push(heldAudioDigest);
  const digest = createHash('sha256').update(JSON.stringify(approval)).digest('hex');
  return {
    result,
    summary: {
      asOf,
      digest,
      ...(heldAudioDigest && { heldAudioDigest }),
      excluded: excluded.length,
      excludedCredits,
      accounts: result.length,
      wallets: result.filter((r) => r.cents > 0).length,
      cents: result.reduce((a, r) => a + r.cents, 0),
      gifts: result.filter((r) => r.gift).length,
    },
  };
}

// Run in a UTC transaction so timestamps embedded in the full rows hash consistently.
async function getHeldAudioDigest(db, at) {
  const { rows } = await db.query(
    `WITH outstanding AS (
      SELECT * FROM public.product_generation_requests
      WHERE funding_source='credits' AND status IN ('pending','queued','running')
    ), held AS (
      SELECT p.run_id, to_jsonb(p)::text AS request, to_jsonb(l)::text AS debit
      FROM outstanding p
      JOIN public.credit_ledger l ON l.idempotency_key='product_generation:' || p.run_id
      CROSS JOIN (SELECT least($1::timestamptz,now()) - interval '45 days' AS deadline) cutoff
      WHERE $1::timestamptz IS NOT NULL
        AND p.action_type='audiobook_generation' AND p.status='running'
        AND p.queue_reference ~ '^[0-9]+$'
        AND p.created_at<cutoff.deadline AND p.updated_at<cutoff.deadline AND p.queued_at<cutoff.deadline
        AND p.terminal_at IS NULL AND p.compensated_at IS NULL
        AND p.credits_spent=3 AND l.amount=-3 AND l.credit_event_type='audioBookGeneration'
        AND l.author_id=p.author_id AND l.story_id=p.story_id
        AND (SELECT count(*) FROM public.credit_ledger WHERE idempotency_key=l.idempotency_key)=1
        AND NOT EXISTS (
          SELECT 1 FROM public.credit_ledger r
          WHERE r.idempotency_key='product_generation_refund:' || p.run_id
        )
    )
    SELECT request, debit FROM held
    WHERE (SELECT count(*) FROM outstanding)=2 AND (SELECT count(DISTINCT run_id) FROM held)=2
    ORDER BY run_id`,
    [at],
  );
  if (rows.length !== 2) throw Error('Held audiobook jobs or their legacy debits are ineligible');
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

async function assertDrained(db, at, heldAudioDigest) {
  const {
    rows: [result],
  } = await db.query(
    `
 SELECT
 EXISTS(SELECT 1 FROM print_fulfillments WHERE status='awaiting_ticket' AND credits_spent>0)
 OR (NOT $1::boolean AND EXISTS(
   SELECT 1 FROM product_generation_requests WHERE funding_source='credits' AND status IN ('pending','queued','running')
 ))
 OR EXISTS(SELECT 1 FROM story_generation_requests WHERE direct_order_id IS NULL AND terminal_at IS NULL AND (
   status IN ('queued','retrying','publishing','published','running','processing','pending')
   OR (status='delivery_failed' AND compensated_at IS NULL)
 ))
 OR (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND (
   (tgrelid='public.credit_ledger'::regclass AND tgname IN (
     'reject_retired_credit_ledger','reject_retired_credit_ledger_row_update'
   ))
   OR (tgrelid='public.author_credit_balances'::regclass AND tgname='reject_retired_credit_balances')
   OR (tgrelid='public.payment_orders'::regclass AND tgname='reject_retired_credit_checkout')
 ))<>4 AS blocked`,
    [Boolean(heldAudioDigest)],
  );
  if (result.blocked)
    throw Error('Drain legacy reservations and install all credit cutover guards first');
  if (heldAudioDigest && (await getHeldAudioDigest(db, at)) !== heldAudioDigest)
    throw Error('Held audiobook snapshot changed. Review it again before cutover.');
}

async function apply(db, rows) {
  // Re-running the identical manifest is a no-op, even when balances have since been spent.
  await db.query(
    'CREATE TEMP TABLE conversion(author_id uuid primary key,cents int,gift int,images int,texts int) ON COMMIT DROP',
  );
  await db.query(
    'INSERT INTO conversion SELECT * FROM jsonb_populate_recordset(NULL::conversion,$1::jsonb)',
    [JSON.stringify(rows)],
  );
  const mismatch =
    await db.query(`SELECT 1 FROM conversion c JOIN direct_entitlement_ledger e USING(author_id)
 LEFT JOIN direct_wallet_ledger w ON w.author_id=c.author_id AND w.idempotency_key='legacy:v1'
 WHERE e.kind='grant' AND e.action_id='registration' AND
 (e.product IS DISTINCT FROM 'legacy_migration' OR (e.free_ebooks,e.free_image_edits,e.free_text_edits,coalesce(w.amount_cents,0))
 IS DISTINCT FROM (c.gift,c.images,c.texts,c.cents)) LIMIT 1`);
  if (mismatch.rows.length) throw Error('Previously migrated account changed');
  await db.query(`WITH fresh AS (
 INSERT INTO direct_entitlement_ledger(author_id,action_id,kind,product,free_ebooks,free_image_edits,free_text_edits)
 SELECT author_id,'registration','grant','legacy_migration',gift,images,texts FROM conversion
 ON CONFLICT DO NOTHING RETURNING *)
 INSERT INTO direct_entitlements(author_id,free_ebooks,free_image_edits,free_text_edits)
 SELECT author_id,free_ebooks,free_image_edits,free_text_edits FROM fresh`);
  await db.query(`WITH fresh AS (
 INSERT INTO direct_wallet_ledger(author_id,amount_cents,kind,idempotency_key)
 SELECT author_id,cents,'legacy_migration','legacy:v1' FROM conversion WHERE cents>0
 ON CONFLICT DO NOTHING RETURNING *)
 INSERT INTO direct_wallets(author_id,balance_cents) SELECT author_id,amount_cents FROM fresh`);
  const invalid = await db.query(`SELECT 1 FROM conversion c
 LEFT JOIN direct_wallets w USING(author_id) LEFT JOIN direct_entitlements e USING(author_id)
 WHERE e.author_id IS NULL OR coalesce(w.balance_cents,0)<>(SELECT coalesce(sum(amount_cents),0) FROM direct_wallet_ledger l WHERE l.author_id=c.author_id)
 OR (e.free_ebooks,e.free_image_edits,e.free_text_edits,e.purchased_image_edits,e.purchased_text_edits) IS DISTINCT FROM
 (SELECT ROW(sum(free_ebooks)::int,sum(free_image_edits)::int,sum(free_text_edits)::int,sum(purchased_image_edits)::int,sum(purchased_text_edits)::int) FROM direct_entitlement_ledger l WHERE l.author_id=c.author_id) LIMIT 1`);
  if (invalid.rows.length) throw Error('Migration reconciliation failed');
}

async function main() {
  const { Client } = require('pg');
  const { parseArgs } = require('node:util');
  const { values: v } = parseArgs({
    options: {
      at: { type: 'string' },
      exclude: { type: 'string' },
      apply: { type: 'boolean' },
      digest: { type: 'string' },
      backup: { type: 'string' },
      reviewed: { type: 'boolean' },
      'review-held-audio': { type: 'boolean' },
      'held-audio-digest': { type: 'string' },
    },
  });
  const at = new Date(v.at).toISOString();
  const heldAudioDigest = v['held-audio-digest'];
  if (v['review-held-audio'] && (v.apply || v.exclude || heldAudioDigest !== undefined))
    throw Error('Review held audiobook jobs in a separate read-only command');
  if (heldAudioDigest !== undefined && (!v.exclude || !/^[0-9a-f]{64}$/.test(heldAudioDigest)))
    throw Error('Pass the reviewed held-audio SHA-256 digest with the exclusion file');
  if (v.apply && (!v.backup?.trim() || !v.reviewed || !v.digest || Date.parse(at) > Date.now()))
    throw Error('Missing backup, cutover, reconciliation or approval digest');
  const env = process.env;
  const db = new Client({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
    application_name: 'direct-payment-cutover',
  });
  await db.connect();
  try {
    await db.query(
      v.apply
        ? 'BEGIN ISOLATION LEVEL SERIALIZABLE'
        : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
    );
    await db.query("SET LOCAL lock_timeout='5s'");
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    if (v.apply)
      await db.query(
        `LOCK TABLE authors, credit_ledger, author_credit_balances, ai_edits, story_generation_requests,
          product_generation_requests, print_fulfillments, stories, direct_wallets, direct_wallet_ledger,
          direct_entitlements, direct_entitlement_ledger, payment_orders, direct_orders, promotion_codes,
          promotion_code_redemptions, direct_order_refunds, direct_edit_jobs IN SHARE ROW EXCLUSIVE MODE`,
      );
    if (v['review-held-audio']) {
      const digest = await getHeldAudioDigest(db, at);
      console.log(JSON.stringify({ heldAudioCount: 2, heldAudioDigest: digest }));
      return;
    }
    const rows = (await db.query(snapshotSql, [at])).rows;
    if (!v.exclude) {
      console.log(
        JSON.stringify({
          reviewOnly: true,
          candidates: rows.filter((r) => r.mock_candidate).map((r) => r.author_id),
        }),
      );
      return;
    }
    const exclusions = JSON.parse(readFileSync(v.exclude, 'utf8'));
    if (!Array.isArray(exclusions)) throw Error('Invalid exclusions');
    await assertDrained(db, at, heldAudioDigest);
    const { summary, result } = plan(rows, exclusions, at, heldAudioDigest);
    if (v.apply) {
      if (summary.digest !== v.digest) throw Error('Changed snapshot. Review a new dry run.');
      await apply(db, result);
      await db.query('COMMIT');
    }
    console.log(JSON.stringify({ ...summary, applied: !!v.apply, backup: v.backup }));
  } finally {
    await db.query('ROLLBACK').catch(() => {});
    await db.end();
  }
}
module.exports = { plan, apply, snapshotSql, assertDrained, getHeldAudioDigest };
if (require.main === module)
  main().catch((e) => {
    console.error(e.code || e.message);
    process.exitCode = 1;
  });
