import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  DirectOptions,
  DirectOrderStatus,
  DirectProduct,
} from '@/lib/direct-payments/catalog';
import { authors } from './authors';
import { paymentOrders } from './payments';

export const directWallets = pgTable(
  'direct_wallets',
  {
    authorId: uuid('author_id')
      .primaryKey()
      .references(() => authors.authorId, { onDelete: 'restrict' }),
    balanceCents: integer('balance_cents').default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [check('direct_wallet_balance_nonnegative', sql`${t.balanceCents} >= 0`)],
);

export const directEntitlements = pgTable(
  'direct_entitlements',
  {
    authorId: uuid('author_id')
      .primaryKey()
      .references(() => authors.authorId, { onDelete: 'restrict' }),
    freeEbooks: integer('free_ebooks').default(0).notNull(),
    freeImageEdits: integer('free_image_edits').default(0).notNull(),
    freeTextEdits: integer('free_text_edits').default(0).notNull(),
    purchasedImageEdits: integer('purchased_image_edits').default(0).notNull(),
    purchasedTextEdits: integer('purchased_text_edits').default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      'direct_entitlement_balances_nonnegative',
      sql`least(${t.freeEbooks}, ${t.freeImageEdits}, ${t.freeTextEdits}, ${t.purchasedImageEdits}, ${t.purchasedTextEdits}) >= 0`,
    ),
  ],
);

export const directOrders = pgTable(
  'direct_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => authors.authorId, { onDelete: 'restrict' }),
    requestKey: uuid('request_key').notNull(),
    product: text('product').$type<DirectProduct>().notNull(),
    targetId: uuid('target_id'),
    options: jsonb('options').$type<DirectOptions>(),
    requestHash: text('request_hash').notNull(),
    status: text('status').$type<DirectOrderStatus>().notNull(),
    priceCents: integer('price_cents').notNull(),
    walletCents: integer('wallet_cents').notNull(),
    stripeCents: integer('stripe_cents').notNull(),
    isFree: boolean('is_free').default(false).notNull(),
    paymentOrderId: uuid('payment_order_id').references(() => paymentOrders.orderId, {
      onDelete: 'restrict',
    }),
    actionId: uuid('action_id'),
    returnUrl: text('return_url'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    capturedAt: timestamp('captured_at', { withTimezone: true }),
    restoredAt: timestamp('restored_at', { withTimezone: true }),
    refundedCents: integer('refunded_cents').notNull().default(0),
    balanceConvertedCents: integer('balance_converted_cents').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('direct_orders_request_unique').on(t.authorId, t.requestKey),
    uniqueIndex('direct_orders_payment_unique').on(t.paymentOrderId),
    uniqueIndex('direct_orders_action_unique').on(t.authorId, t.product, t.actionId),
    index('direct_orders_target_idx').on(t.authorId, t.targetId, t.product, t.status),
    index('direct_orders_expiry_idx').on(t.status, t.expiresAt),
    check(
      'direct_orders_status_check',
      sql`${t.status} in ('pending_payment', 'ready', 'consumed', 'expired', 'refunded')`,
    ),
    check(
      'direct_orders_product_check',
      sql`${t.product} in ('ebook', 'premium_ebook', 'audiobook', 'self_print', 'image_edits', 'text_edits', 'print')`,
    ),
    check(
      'direct_orders_amounts_check',
      sql`${t.walletCents} >= 0 and (${t.stripeCents} = 0 or ${t.stripeCents} >= 50) and ${t.priceCents} = ${t.walletCents} + ${t.stripeCents} and ${t.isFree} = (${t.priceCents} = 0) and ${t.refundedCents} between 0 and ${t.stripeCents}`,
    ),
    check(
      'direct_orders_balance_conversion_check',
      sql`${t.balanceConvertedCents} between 0 and ${t.stripeCents} - ${t.refundedCents}`,
    ),
  ],
);

export const directWalletLedger = pgTable(
  'direct_wallet_ledger',
  {
    entryId: uuid('entry_id').primaryKey().defaultRandom(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => authors.authorId, { onDelete: 'restrict' }),
    orderId: uuid('order_id').references(() => directOrders.id, { onDelete: 'restrict' }),
    amountCents: integer('amount_cents').notNull(),
    kind: text('kind')
      .$type<
        'legacy_migration' | 'grant' | 'reserve' | 'release' | 'refund_to_balance' | 'forfeit'
      >()
      .notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('direct_wallet_ledger_entry_unique').on(t.authorId, t.idempotencyKey),
    check('direct_wallet_ledger_amount_nonzero', sql`${t.amountCents} <> 0`),
  ],
);

export const directEntitlementLedger = pgTable(
  'direct_entitlement_ledger',
  {
    entryId: uuid('entry_id').primaryKey().defaultRandom(),
    authorId: uuid('author_id')
      .notNull()
      .references(() => authors.authorId, { onDelete: 'restrict' }),
    actionId: text('action_id').notNull(),
    kind: text('kind').$type<'grant' | 'pack' | 'spend' | 'release' | 'revoke'>().notNull(),
    product: text('product'),
    freeEbooks: integer('free_ebooks').default(0).notNull(),
    freeImageEdits: integer('free_image_edits').default(0).notNull(),
    freeTextEdits: integer('free_text_edits').default(0).notNull(),
    purchasedImageEdits: integer('purchased_image_edits').default(0).notNull(),
    purchasedTextEdits: integer('purchased_text_edits').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('direct_entitlement_ledger_entry_unique').on(t.authorId, t.actionId, t.kind)],
);

export type DirectRefundStatus =
  'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';

export const directOrderRefunds = pgTable(
  'direct_order_refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => directOrders.id, { onDelete: 'restrict' }),
    requestKey: uuid('request_key').notNull(),
    amountCents: integer('amount_cents').notNull(),
    actorId: text('actor_id'),
    status: text('status').$type<DirectRefundStatus>().notNull().default('pending'),
    providerRefundId: text('provider_refund_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('direct_order_refunds_request_unique').on(t.orderId, t.requestKey),
    uniqueIndex('direct_order_refunds_provider_unique').on(t.providerRefundId),
    index('direct_order_refunds_status_idx').on(t.orderId, t.status),
    check('direct_order_refunds_amount_check', sql`${t.amountCents} > 0`),
    check(
      'direct_order_refunds_status_check',
      sql`${t.status} in ('pending', 'requires_action', 'succeeded', 'failed', 'canceled')`,
    ),
  ],
);

/** Idempotent evidence for support. Does not authorize a payment or adjustment. */
export const paymentReviews = pgTable('payment_reviews', {
  key: text('key').primaryKey(),
  authorId: uuid('author_id').notNull(),
  reason: text('reason').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
});
export const directPrintCheckouts = pgTable(
  'direct_print_checkouts',
  {
    orderId: uuid('order_id')
      .primaryKey()
      .references(() => directOrders.id, { onDelete: 'cascade' }),
    snapshot: jsonb('snapshot').notNull(),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('direct_print_checkouts_due_idx').on(t.nextAttemptAt)],
);
