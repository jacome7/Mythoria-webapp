import {
  bigint,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { authors } from './authors';
import { stories } from './stories';
import type { OpenAiEventData } from '@/lib/openai-ads/events';
import type { AdContext, StoredStoryAdsEvidence } from '@/lib/openai-ads/types';

export interface AnalyticsConsent {
  /** Internal only. Server-verified action snapshot, or null when no identity was verified. */
  actionGrantMs?: number | null;
  analyticsStorage: 'granted';
  adUserData: 'granted' | 'denied';
  adPersonalization: 'granted' | 'denied';
}

export const analyticsAttributions = pgTable(
  'analytics_attributions',
  {
    attributionId: uuid('attribution_id').primaryKey().defaultRandom(),
    authorId: uuid('author_id').references(() => authors.authorId, { onDelete: 'set null' }),
    clientId: varchar('client_id', { length: 100 }).notNull(),
    sessionId: bigint('session_id', { mode: 'number' }),
    engagementTimeMsec: integer('engagement_time_msec'),
    consent: jsonb('consent').$type<AnalyticsConsent>().notNull(),
    landingSlug: varchar('landing_slug', { length: 160 }),
    primaryIntent: varchar('primary_intent', { length: 120 }),
    utmSource: varchar('utm_source', { length: 255 }),
    utmMedium: varchar('utm_medium', { length: 255 }),
    utmCampaign: varchar('utm_campaign', { length: 255 }),
    utmId: varchar('utm_id', { length: 255 }),
    utmTerm: varchar('utm_term', { length: 255 }),
    utmContent: varchar('utm_content', { length: 255 }),
    gclid: varchar('gclid', { length: 255 }),
    gbraid: varchar('gbraid', { length: 255 }),
    wbraid: varchar('wbraid', { length: 255 }),
    firstLandingPath: varchar('first_landing_path', { length: 160 }),
    firstPrimaryIntent: varchar('first_primary_intent', { length: 120 }),
    firstUtmSource: varchar('first_utm_source', { length: 255 }),
    firstUtmMedium: varchar('first_utm_medium', { length: 255 }),
    firstUtmCampaign: varchar('first_utm_campaign', { length: 255 }),
    firstUtmId: varchar('first_utm_id', { length: 255 }),
    firstUtmTerm: varchar('first_utm_term', { length: 255 }),
    firstUtmContent: varchar('first_utm_content', { length: 255 }),
    firstClickIdentifier: varchar('first_click_identifier', { length: 255 }),
    firstClickIdentifierKind: varchar('first_click_identifier_kind', { length: 16 }),
    latestPath: varchar('latest_path', { length: 160 }),
    latestReferrerPath: varchar('latest_referrer_path', { length: 160 }),
    latestAttributionAt: timestamp('latest_attribution_at', { withTimezone: true }),
    storyShareItemId: varchar('story_share_item_id', { length: 12 }),
    storyShareMethod: varchar('story_share_method', { length: 32 }),
    storyShareScope: varchar('story_share_scope', { length: 32 }),
    storyShareTouchedAt: timestamp('story_share_touched_at', { withTimezone: true }),
    storyShareExpiresAt: timestamp('story_share_expires_at', { withTimezone: true }),
    // OpenAI Ads click/browser references; stored only with advertising consent.
    oppref: varchar('oppref', { length: 512 }),
    opprefCapturedAt: timestamp('oppref_captured_at', { withTimezone: true }),
    obref: varchar('obref', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    linkedAt: timestamp('linked_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consentVersion: integer('consent_version'),
    consentChoiceAt: timestamp('consent_choice_at', { withTimezone: true }),
    advertisingRevokedAt: timestamp('advertising_revoked_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => ({
    authorIdIdx: index('analytics_attributions_author_id_idx').on(table.authorId),
    expiresAtIdx: index('analytics_attributions_expires_at_idx').on(table.expiresAt),
  }),
);

export const analyticsOutbox = pgTable(
  'analytics_outbox',
  {
    outboxId: uuid('outbox_id').primaryKey().defaultRandom(),
    dedupeKey: varchar('dedupe_key', { length: 255 }).notNull(),
    eventName: varchar('event_name', { length: 40 }).notNull(),
    authorId: uuid('author_id').references(() => authors.authorId, { onDelete: 'set null' }),
    attributionId: uuid('attribution_id').references(() => analyticsAttributions.attributionId, {
      onDelete: 'set null',
    }),
    clientId: varchar('client_id', { length: 100 }),
    userId: varchar('user_id', { length: 255 }),
    sessionId: bigint('session_id', { mode: 'number' }),
    consent: jsonb('consent').$type<AnalyticsConsent>(),
    pageLocation: varchar('page_location', { length: 2048 }),
    pageReferrer: varchar('page_referrer', { length: 2048 }),
    engagementTimeMsec: integer('engagement_time_msec'),
    params: jsonb('params').$type<Record<string, unknown>>().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    availableAt: timestamp('available_at', { withTimezone: true }).defaultNow().notNull(),
    attempts: integer('attempts').default(0).notNull(),
    claimToken: uuid('claim_token'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    skippedAt: timestamp('skipped_at', { withTimezone: true }),
    suppressionReason: varchar('suppression_reason', { length: 48 }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    dedupeKeyUnique: uniqueIndex('analytics_outbox_dedupe_key_unique').on(table.dedupeKey),
    pendingIdx: index('analytics_outbox_pending_idx').on(
      table.deliveredAt,
      table.skippedAt,
      table.availableAt,
    ),
    claimIdx: index('analytics_outbox_claim_idx').on(
      table.deliveredAt,
      table.skippedAt,
      table.availableAt,
      table.claimedAt,
    ),
    attributionIdx: index('analytics_outbox_attribution_id_idx').on(table.attributionId),
  }),
);

export const storyGenerationRequests = pgTable(
  'story_generation_requests',
  {
    runId: uuid('run_id').primaryKey(),
    directOrderId: uuid('direct_order_id'),
    storyId: uuid('story_id')
      .notNull()
      .references(() => stories.storyId, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => authors.authorId, { onDelete: 'cascade' }),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    creditsSpent: integer('credits_spent').notNull(),
    attributionId: uuid('attribution_id').references(() => analyticsAttributions.attributionId, {
      onDelete: 'set null',
    }),
    clientId: varchar('client_id', { length: 100 }),
    sessionId: bigint('session_id', { mode: 'number' }),
    consent: jsonb('consent').$type<AnalyticsConsent>(),
    storyAdsEvidence: jsonb('story_ads_evidence').$type<StoredStoryAdsEvidence>(),
    status: varchar('status', { length: 32 }).default('queued').notNull(),
    publishAttempts: integer('publish_attempts').default(0).notNull(),
    availableAt: timestamp('available_at', { withTimezone: true }).defaultNow().notNull(),
    messageId: varchar('message_id', { length: 255 }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    terminalAt: timestamp('terminal_at', { withTimezone: true }),
    compensatedAt: timestamp('compensated_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    idempotencyKeyUnique: uniqueIndex('story_generation_requests_idempotency_key_unique').on(
      table.idempotencyKey,
    ),
    pendingIdx: index('story_generation_requests_pending_idx').on(table.status, table.availableAt),
    storyIdx: index('story_generation_requests_story_id_idx').on(table.storyId),
  }),
);

export type ProductGenerationAction = 'audiobook_generation' | 'self_print';
export type ProductGenerationFundingSource = 'credits' | 'survey_reward' | 'direct_payment';
export type ProductGenerationStatus = 'pending' | 'queued' | 'running' | 'completed' | 'failed';

/**
 * Durable customer request that connects a paid WebApp action to its workflow run.
 * Recipient details and story content deliberately do not belong in this table.
 */
export const productGenerationRequests = pgTable(
  'product_generation_requests',
  {
    runId: uuid('run_id').primaryKey(),
    actionType: varchar('action_type', { length: 32 }).$type<ProductGenerationAction>().notNull(),
    storyId: uuid('story_id')
      .notNull()
      .references(() => stories.storyId, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => authors.authorId, { onDelete: 'cascade' }),
    userId: varchar('user_id', { length: 255 }),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    creditsSpent: integer('credits_spent').notNull(),
    attributionId: uuid('attribution_id').references(() => analyticsAttributions.attributionId, {
      onDelete: 'set null',
    }),
    clientId: varchar('client_id', { length: 100 }),
    sessionId: bigint('session_id', { mode: 'number' }),
    consent: jsonb('consent').$type<AnalyticsConsent>(),
    primaryIntent: varchar('primary_intent', { length: 120 }),
    landingSlug: varchar('landing_slug', { length: 160 }),
    pageLocation: varchar('page_location', { length: 2048 }),
    pageReferrer: varchar('page_referrer', { length: 2048 }),
    engagementTimeMsec: integer('engagement_time_msec'),
    status: varchar('status', { length: 24 })
      .$type<ProductGenerationStatus>()
      .default('pending')
      .notNull(),
    queueReference: varchar('queue_reference', { length: 255 }),
    queuedAt: timestamp('queued_at', { withTimezone: true }),
    terminalAt: timestamp('terminal_at', { withTimezone: true }),
    compensatedAt: timestamp('compensated_at', { withTimezone: true }),
    failureStage: varchar('failure_stage', { length: 80 }),
    failureCode: varchar('failure_code', { length: 80 }),
    deliveryStatus: varchar('delivery_status', { length: 24 }),
    fundingSource: varchar('funding_source', { length: 24 })
      .$type<ProductGenerationFundingSource>()
      .default('credits')
      .notNull(),
    // Logical reference to survey_reward_entitlements (no FK: avoids a circular schema import).
    rewardEntitlementId: uuid('reward_entitlement_id'),
    // OpenAI Ads context captured at request time, read when the run is confirmed queued.
    adContext: jsonb('ad_context').$type<AdContext>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    idempotencyKeyUnique: uniqueIndex('product_generation_requests_idempotency_key_unique').on(
      table.idempotencyKey,
    ),
    terminalIdx: index('product_generation_requests_terminal_idx').on(
      table.actionType,
      table.status,
      table.terminalAt,
    ),
    storyIdx: index('product_generation_requests_story_id_idx').on(table.storyId),
    rewardEntitlementIdx: index('product_generation_requests_reward_entitlement_id_idx').on(
      table.rewardEntitlementId,
    ),
  }),
);

/**
 * Durable outbox of server-side ad conversions (OpenAI Conversions API).
 * `adContext` may hold a raw IP / user agent and must be nulled once the row is delivered.
 */
export const adConversionOutbox = pgTable(
  'ad_conversion_outbox',
  {
    outboxId: uuid('outbox_id').primaryKey().defaultRandom(),
    destination: varchar('destination', { length: 32 }).default('openai').notNull(),
    eventId: varchar('event_id', { length: 255 }).notNull(),
    eventType: varchar('event_type', { length: 40 }).notNull(),
    customEventName: varchar('custom_event_name', { length: 64 }),
    // customEventName ?? eventType: the name the destination deduplicates on.
    dedupeName: varchar('dedupe_name', { length: 64 }).notNull(),
    sourceOutboxId: uuid('source_outbox_id').references(() => analyticsOutbox.outboxId, {
      onDelete: 'set null',
    }),
    authorId: uuid('author_id').references(() => authors.authorId, { onDelete: 'set null' }),
    data: jsonb('data').$type<OpenAiEventData>().notNull(),
    adContext: jsonb('ad_context').$type<AdContext>(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    availableAt: timestamp('available_at', { withTimezone: true }).defaultNow().notNull(),
    attempts: integer('attempts').default(0).notNull(),
    claimToken: uuid('claim_token'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    skippedAt: timestamp('skipped_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    dedupeUnique: uniqueIndex('ad_conversion_outbox_dedupe_unique').on(
      table.destination,
      table.dedupeName,
      table.eventId,
    ),
    pendingIdx: index('ad_conversion_outbox_pending_idx').on(
      table.deliveredAt,
      table.skippedAt,
      table.availableAt,
    ),
    sourceOutboxIdx: index('ad_conversion_outbox_source_outbox_id_idx').on(table.sourceOutboxId),
    authorIdIdx: index('ad_conversion_outbox_author_id_idx').on(table.authorId),
  }),
);

export type AnalyticsAttribution = typeof analyticsAttributions.$inferSelect;
export type NewAnalyticsAttribution = typeof analyticsAttributions.$inferInsert;
export type AnalyticsOutboxEntry = typeof analyticsOutbox.$inferSelect;
export type NewAnalyticsOutboxEntry = typeof analyticsOutbox.$inferInsert;
export type StoryGenerationRequest = typeof storyGenerationRequests.$inferSelect;
export type NewStoryGenerationRequest = typeof storyGenerationRequests.$inferInsert;
export type ProductGenerationRequest = typeof productGenerationRequests.$inferSelect;
export type NewProductGenerationRequest = typeof productGenerationRequests.$inferInsert;
export type AdConversionOutboxEntry = typeof adConversionOutbox.$inferSelect;
export type NewAdConversionOutboxEntry = typeof adConversionOutbox.$inferInsert;

/** Daily first-party aggregates with no row-level visitor, URL or action identifiers. */
export const anonymousAnalyticsDaily = pgTable(
  'anonymous_analytics_daily',
  {
    day: date('day').notNull(),
    category: varchar('category', { length: 16 }).notNull(),
    surface: varchar('surface', { length: 24 }).notNull(),
    outcome: varchar('outcome', { length: 16 }).notNull(),
    count: bigint('count', { mode: 'number' }).notNull(),
  },
  (table) => ({
    key: primaryKey({ columns: [table.day, table.category, table.surface, table.outcome] }),
  }),
);

export const analyticsSignupHandoffs = pgTable(
  'analytics_signup_handoffs',
  {
    handoffId: uuid('handoff_id').primaryKey().defaultRandom(),
    bindingHash: varchar('binding_hash', { length: 64 }).notNull(),
    attributionId: uuid('attribution_id')
      .notNull()
      .references(() => analyticsAttributions.attributionId, { onDelete: 'cascade' }),
    consentVersion: integer('consent_version').notNull(),
    consentChoiceAt: timestamp('consent_choice_at', { withTimezone: true }).notNull(),
    clientId: varchar('client_id', { length: 100 }).notNull(),
    sessionId: bigint('session_id', { mode: 'number' }).notNull(),
    consent: jsonb('consent').$type<AnalyticsConsent>().notNull(),
    campaign: jsonb('campaign').$type<{
      campaign_source: string;
      campaign_medium: string;
      campaign_name?: string;
    }>(),
    landingPath: varchar('landing_path', { length: 160 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    authorId: uuid('author_id').references(() => authors.authorId, { onDelete: 'cascade' }),
  },
  (t) => [index('signup_handoff_expiry_idx').on(t.expiresAt)],
);
