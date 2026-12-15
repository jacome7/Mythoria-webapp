import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '@/db';
import type { AdConversionOutboxEntry } from '@/db/schema';
import { adStart, sendOpenAiEvents, type OpenAiCapiEvent } from './capi';

type Candidate = { entry: AdConversionOutboxEntry; event: OpenAiCapiEvent };

export function sourceKey(e: OpenAiCapiEvent) {
  if (e.type === 'registration_completed' && e.id.startsWith('signup_'))
    return (
      'sign_up:sha256:' +
      createHash('sha256')
        .update('sign_up:' + e.id.slice(7))
        .digest('hex')
    );
  if (e.type === 'lead_created' && e.id.startsWith('story_'))
    return 'story:' + e.id.slice(6) + ':requested';
  if (
    e.type === 'custom' &&
    e.custom_event_name === 'story_generated' &&
    e.id.startsWith('story_generated_')
  )
    return 'story_generation_completed:' + e.id.slice(16);
  if (e.type === 'order_created' && e.id.startsWith('order_')) return 'purchase:' + e.id.slice(6);
  if (e.type === 'checkout_started' && e.id.startsWith('checkout_')) return e.id.slice(9);
}

// Exact event-time evidence AND a still-live grant. Never substitute another device's receipt.
// Keep the shared lock until the bounded HTTP call returns, including on isolated retries.
export async function sendWithReceipts(items: Candidate[]) {
  return db.transaction(async (tx) => {
    const allowed: OpenAiCapiEvent[] = [];
    const blocked = new Set<string>();
    const start = adStart();
    for (const { entry, event } of items) {
      const key = sourceKey(event);
      blocked.add(entry.outboxId);
      if (
        !start ||
        !key ||
        !entry.authorId ||
        entry.occurredAt < start ||
        entry.createdAt < start ||
        entry.occurredAt > new Date()
      )
        continue;
      const commerce = event.type === 'checkout_started' || event.type === 'order_created';
      const source = commerce
        ? sql`
        SELECT metadata->'analytics'->>'attribution_id' AS rid,
          metadata->'analytics'->>'client_id' AS cid,metadata->'analytics'->>'session_id' AS sid,created_at AS ts,metadata#>>'{analytics,consent_version}' AS version,metadata#>>'{analytics,consent_granted_at}' AS granted_at
        FROM payment_orders WHERE order_id::text=${event.type === 'order_created' ? key.slice(9) : key} AND author_id=${entry.authorId}
          AND metadata->'analytics'->>'ad_user_data'='granted'
          AND metadata->'analytics'->>'analytics_storage'='granted'`
        : sql`
        SELECT attribution_id::text AS rid,client_id AS cid,session_id::text AS sid,occurred_at AS ts
        FROM analytics_outbox WHERE dedupe_key=${key} AND author_id=${entry.authorId}
          AND consent->>'analyticsStorage'='granted' AND consent->>'adUserData'='granted'`;
      const result = await tx.execute(sql`
        SELECT r.oppref FROM analytics_attributions r JOIN (${source}) s
        ON r.attribution_id::text=s.rid AND s.cid ~ '^[0-9]+[.][0-9]+$' AND s.sid ~ '^[1-9][0-9]*$'
        AND ${
          commerce
            ? sql`r.consent_version::text=s.version AND r.consent_choice_at=s.granted_at::timestamptz`
            : event.type === 'registration_completed'
              ? sql`EXISTS (
 SELECT 1 FROM analytics_signup_handoffs h
 WHERE h.author_id=r.author_id AND h.attribution_id=r.attribution_id
 AND h.consumed_at IS NOT NULL AND h.client_id=s.cid AND h.session_id::text=s.sid
 AND h.consent_version=r.consent_version AND h.consent_choice_at=r.consent_choice_at
 AND h.occurred_at<=s.ts AND h.consent->>'adUserData'='granted'
 )`
              : sql`r.client_id=s.cid AND r.session_id::text=s.sid`
        }
        JOIN authors a ON a.author_id=r.author_id
        WHERE r.author_id=${entry.authorId} AND a.account_closed_at IS NULL
          AND s.ts>=${start.toISOString()}::timestamptz AND r.created_at<=s.ts
          AND r.created_at<=${entry.occurredAt.toISOString()}::timestamptz
          AND r.revoked_at IS NULL AND r.expires_at>clock_timestamp()
          AND r.advertising_revoked_at IS NULL
          AND r.consent->>'adUserData'='granted' AND r.consent->>'analyticsStorage'='granted'
        FOR SHARE OF r`);
      const receipt = result.rows[0];
      const external = event.user?.external_ids_sha256?.[0];
      if (!receipt || !external || !/^[a-f0-9]{64}$/.test(external)) continue;
      blocked.delete(entry.outboxId);
      allowed.push({
        ...event,
        id: createHash('sha256')
          .update('mythoria:ads:' + event.id)
          .digest('hex'),
        source_url: 'https://mythoria.pt/',
        user: { external_ids_sha256: [external] },
        oppref:
          event.oppref &&
          event.oppref === receipt.oppref &&
          /^[A-Za-z0-9_.~-]{1,512}$/.test(event.oppref)
            ? event.oppref
            : undefined,
      });
    }
    const result = allowed.length ? await sendOpenAiEvents(allowed) : { ok: true as const };
    return { result, blocked };
  });
}
