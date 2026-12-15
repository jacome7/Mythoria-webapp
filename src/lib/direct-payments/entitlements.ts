import { accountAvailable } from '@/lib/direct-payments/account';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '@/db';
import {
  authors,
  directEntitlementLedger,
  directEntitlements,
  directOrderRefunds,
  directOrders,
  directWalletLedger,
  directWallets,
} from '@/db/schema';
import { openDirectRefundStatuses, type DirectPackProduct } from './catalog';
import { DirectPaymentError, requireDirectPayments } from './flags';

export type DirectTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const directOrderWalletRelease = alias(directWalletLedger, 'wallet_release');
export const directOrderWalletReleaseMatch = and(
  eq(directOrderWalletRelease.authorId, directOrders.authorId),
  eq(directOrderWalletRelease.orderId, directOrders.id),
  eq(directOrderWalletRelease.kind, 'release'),
  gt(directOrderWalletRelease.amountCents, 0),
  sql`${directOrderWalletRelease.idempotencyKey} = 'release:' || ${directOrders.id}::text`,
);

const emptyEntitlements = {
  freeEbooks: 0,
  freeImageEdits: 0,
  freeTextEdits: 0,
  purchasedImageEdits: 0,
  purchasedTextEdits: 0,
};

export async function lockDirectAuthor(tx: DirectTransaction, authorId: string) {
  await tx.insert(directWallets).values({ authorId }).onConflictDoNothing();
  const [wallet] = await tx
    .select()
    .from(directWallets)
    .where(eq(directWallets.authorId, authorId))
    .for('update');
  return wallet;
}

// Serialize new spending with account closure. Recovery and refunds may still read closed accounts.
export async function lockActiveDirectAuthor(tx: DirectTransaction, authorId: string) {
  const wallet = await lockDirectAuthor(tx, authorId);
  const [author] = await tx
    .select({ available: accountAvailable() })
    .from(authors)
    .where(eq(authors.authorId, authorId));
  if (!author || !author.available) throw new DirectPaymentError('account_unavailable');
  return wallet;
}

export async function getDirectBalance(
  authorId: string,
  reader: typeof db | DirectTransaction = db,
) {
  const [wallet, entitlement] = await Promise.all([
    reader
      .select({ balanceCents: directWallets.balanceCents })
      .from(directWallets)
      .where(eq(directWallets.authorId, authorId)),
    reader
      .select({
        freeEbooks: directEntitlements.freeEbooks,
        freeImageEdits: directEntitlements.freeImageEdits,
        freeTextEdits: directEntitlements.freeTextEdits,
        purchasedImageEdits: directEntitlements.purchasedImageEdits,
        purchasedTextEdits: directEntitlements.purchasedTextEdits,
      })
      .from(directEntitlements)
      .where(eq(directEntitlements.authorId, authorId)),
  ]);
  return {
    currency: 'EUR' as const,
    balanceCents: wallet[0]?.balanceCents ?? 0,
    ...(entitlement[0] ?? emptyEntitlements),
  };
}

/** Call with the author's wallet lock held. */
export async function applyWalletEntry(
  tx: DirectTransaction,
  entry: typeof directWalletLedger.$inferInsert,
) {
  if (entry.amountCents === 0) return;
  const [created] = await tx
    .insert(directWalletLedger)
    .values(entry)
    .onConflictDoNothing()
    .returning();
  if (!created) {
    const [existing] = await tx
      .select()
      .from(directWalletLedger)
      .where(
        and(
          eq(directWalletLedger.authorId, entry.authorId),
          eq(directWalletLedger.idempotencyKey, entry.idempotencyKey),
        ),
      );
    if (
      !existing ||
      existing.kind !== entry.kind ||
      existing.amountCents !== entry.amountCents ||
      existing.orderId !== (entry.orderId ?? null)
    ) {
      throw new DirectPaymentError('wallet_entry_conflict');
    }
    return;
  }
  await tx
    .update(directWallets)
    .set({
      balanceCents: sql`${directWallets.balanceCents} + ${created.amountCents}`,
      updatedAt: new Date(),
    })
    .where(eq(directWallets.authorId, entry.authorId));
}

/** Call with the author's wallet lock held. */
export async function applyEntitlementEntry(
  tx: DirectTransaction,
  entry: typeof directEntitlementLedger.$inferInsert,
) {
  const [created] = await tx
    .insert(directEntitlementLedger)
    .values(entry)
    .onConflictDoNothing()
    .returning();
  if (!created) return;
  await tx.insert(directEntitlements).values({ authorId: entry.authorId }).onConflictDoNothing();
  await tx
    .update(directEntitlements)
    .set({
      freeEbooks: sql`${directEntitlements.freeEbooks} + ${created.freeEbooks}`,
      freeImageEdits: sql`${directEntitlements.freeImageEdits} + ${created.freeImageEdits}`,
      freeTextEdits: sql`${directEntitlements.freeTextEdits} + ${created.freeTextEdits}`,
      purchasedImageEdits: sql`${directEntitlements.purchasedImageEdits} + ${created.purchasedImageEdits}`,
      purchasedTextEdits: sql`${directEntitlements.purchasedTextEdits} + ${created.purchasedTextEdits}`,
      updatedAt: new Date(),
    })
    .where(eq(directEntitlements.authorId, entry.authorId));
}

export async function grantDirectRegistrationAllowances(authorId: string, tx?: DirectTransaction) {
  const grant = async (transaction: DirectTransaction) => {
    await lockDirectAuthor(transaction, authorId);
    await applyEntitlementEntry(transaction, {
      authorId,
      actionId: 'registration',
      kind: 'grant',
      freeEbooks: 1,
      freeImageEdits: 1,
      freeTextEdits: 5,
    });
  };
  return tx ? grant(tx) : db.transaction(grant);
}

type EditEntitlement = 'image_edit' | 'text_edit' | 'translation';

async function hasPendingFullPackRefund(
  tx: DirectTransaction,
  authorId: string,
  product: DirectPackProduct,
) {
  const [pending] = await tx
    .select({ orderId: directOrders.id })
    .from(directOrders)
    .innerJoin(directOrderRefunds, eq(directOrderRefunds.orderId, directOrders.id))
    .where(
      and(
        eq(directOrders.authorId, authorId),
        eq(directOrders.product, product),
        eq(directOrders.status, 'consumed'),
        inArray(directOrderRefunds.status, [...openDirectRefundStatuses]),
      ),
    )
    .groupBy(directOrders.id)
    .having(
      sql`sum(${directOrderRefunds.amountCents}) + ${directOrders.refundedCents} >= ${directOrders.stripeCents}`,
    )
    .limit(1);
  return Boolean(pending);
}

export async function spendDirectEntitlement(
  input: { authorId: string; product: EditEntitlement; units?: number; actionId: string },
  tx?: DirectTransaction,
) {
  requireDirectPayments();
  const units = input.units ?? 1;
  if (!Number.isSafeInteger(units) || units < 1)
    throw new DirectPaymentError('invalid_edit_units', 400);

  const spend = async (transaction: DirectTransaction) => {
    await lockActiveDirectAuthor(transaction, input.authorId);
    const previous = await transaction
      .select()
      .from(directEntitlementLedger)
      .where(
        and(
          eq(directEntitlementLedger.authorId, input.authorId),
          eq(directEntitlementLedger.actionId, input.actionId),
        ),
      );
    const priorSpend = previous.find((entry) => entry.kind === 'spend');
    if (priorSpend) {
      if (previous.some((entry) => entry.kind === 'release'))
        throw new DirectPaymentError('edit_reservation_released');
      const deducted = -(
        priorSpend.freeImageEdits +
        priorSpend.purchasedImageEdits +
        priorSpend.freeTextEdits +
        priorSpend.purchasedTextEdits
      );
      if (priorSpend.product !== input.product || deducted !== units)
        throw new DirectPaymentError('edit_action_conflict');
      return;
    }
    const balance = await getDirectBalance(input.authorId, transaction);
    const image = input.product === 'image_edit';
    const free = Math.min(units, image ? balance.freeImageEdits : balance.freeTextEdits);
    const paid = units - free;
    if (paid > (image ? balance.purchasedImageEdits : balance.purchasedTextEdits)) {
      throw new DirectPaymentError(image ? 'image_edits_required' : 'text_edits_required', 402);
    }
    if (
      paid > 0 &&
      (await hasPendingFullPackRefund(
        transaction,
        input.authorId,
        image ? 'image_edits' : 'text_edits',
      ))
    ) {
      throw new DirectPaymentError('direct_pack_refund_in_progress');
    }
    await applyEntitlementEntry(transaction, {
      authorId: input.authorId,
      actionId: input.actionId,
      kind: 'spend',
      product: input.product,
      createdAt: new Date(),
      ...(image
        ? { freeImageEdits: -free, purchasedImageEdits: -paid }
        : { freeTextEdits: -free, purchasedTextEdits: -paid }),
    });
  };
  return tx ? spend(tx) : db.transaction(spend);
}

export async function restoreDirectEntitlement(
  input: { authorId: string; actionId: string },
  tx?: DirectTransaction,
) {
  const restore = async (transaction: DirectTransaction) => {
    await lockDirectAuthor(transaction, input.authorId);
    const [spend] = await transaction
      .select()
      .from(directEntitlementLedger)
      .where(
        and(
          eq(directEntitlementLedger.authorId, input.authorId),
          eq(directEntitlementLedger.actionId, input.actionId),
          eq(directEntitlementLedger.kind, 'spend'),
        ),
      );
    if (!spend) return;
    await applyEntitlementEntry(transaction, {
      ...input,
      kind: 'release',
      product: spend.product,
      freeImageEdits: -spend.freeImageEdits,
      freeTextEdits: -spend.freeTextEdits,
      purchasedImageEdits: -spend.purchasedImageEdits,
      purchasedTextEdits: -spend.purchasedTextEdits,
    });
  };
  return tx ? restore(tx) : db.transaction(restore);
}
