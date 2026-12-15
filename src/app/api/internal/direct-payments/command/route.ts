import { accountAvailable } from '@/lib/direct-payments/account';
import { z } from 'zod';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  printFulfillmentCosts,
  printFulfillments,
  paymentOrders,
  directOrderRefunds,
  directOrders,
  directWalletLedger,
  authors,
  directEditJobs,
} from '@/db/schema';
import { verifyPrintIdentity } from '@/lib/print/oidc';
import { DirectPaymentError, isDirectPaymentsEnabled } from '@/lib/direct-payments/flags';
import {
  applyWalletEntry,
  directOrderWalletRelease,
  directOrderWalletReleaseMatch,
  getDirectBalance,
  lockDirectAuthor,
} from '@/lib/direct-payments/entitlements';
import {
  DIRECT_PRICES,
  DIRECT_PRINT_PRICES,
  DIRECT_PRINT_GROUND_CENTS,
  DIRECT_PRINT_EXTRA_CHAPTER_CENTS,
  openDirectRefundStatuses,
} from '@/lib/direct-payments/catalog';
import { refundExternalDirectOrder } from '@/lib/direct-payments/stripe';
import { finishDirectEditJob } from '@/lib/direct-edit-jobs';

const id = z.uuid();
const mutation = z.object({ requestKey: id, reason: z.string().trim().min(5).max(400) });
const command = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('overview'), authorId: id.optional() }),
  z.object({ operation: z.literal('grantStatus'), authorId: id, requestKey: id }),
  mutation.extend({
    operation: z.literal('grant'),
    authorId: id,
    amountCents: z.number().int().positive().max(100000),
  }),
  mutation.extend({
    operation: z.literal('refund'),
    orderId: id,
    amountCents: z.number().int().positive(),
  }),
  mutation.extend({ operation: z.literal('failedEdit'), jobId: id }),
]);

async function grantReceipt(
  reader: Pick<typeof db, 'select'>,
  authorId: string,
  requestKey: string,
) {
  const [entry] = await reader
    .select({ entryId: directWalletLedger.entryId, amountCents: directWalletLedger.amountCents })
    .from(directWalletLedger)
    .where(
      and(
        eq(directWalletLedger.authorId, authorId),
        eq(directWalletLedger.kind, 'grant'),
        eq(directWalletLedger.idempotencyKey, 'admin:' + requestKey),
      ),
    );
  return entry;
}

export async function POST(request: Request) {
  // The WebApp and Admin already authenticate this dedicated Cloud Run identity for print commands.
  try {
    await verifyPrintIdentity(request, 'admin');
  } catch {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const parsed = command.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'Invalid command' }, { status: 400 });
  const cmd = parsed.data;
  if (!isDirectPaymentsEnabled() && cmd.operation === 'grant')
    return Response.json({ error: 'Disabled' }, { status: 409 });
  try {
    if (cmd.operation === 'grantStatus') {
      const entry = await grantReceipt(db, cmd.authorId, cmd.requestKey);
      return Response.json(
        { applied: !!entry, ...entry },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    if (cmd.operation === 'overview') {
      const authorId = cmd.authorId;
      const orders = await db
        .select({
          id: directOrders.id,
          authorId: directOrders.authorId,
          product: directOrders.product,
          runId: sql<
            string | null
          >`case when ${directOrders.product}='print' then ${printFulfillments.runId} else ${directOrders.actionId} end`,
          storyId: directOrders.targetId,
          luluEur: printFulfillmentCosts.amountEur,
          stripeFeeCents: sql<
            number | null
          >`case when ${paymentOrders.metadata}#>>'{stripe,feeCurrency}'='eur' then (${paymentOrders.metadata}#>>'{stripe,feeCents}')::integer end`,
          convertedCents: directOrders.balanceConvertedCents,
          walletReleaseCents: directOrderWalletRelease.amountCents,
          priceCents: directOrders.priceCents,
          walletCents: directOrders.walletCents,
          stripeCents: directOrders.stripeCents,
          status: directOrders.status,
          refundedCents: directOrders.refundedCents,
          pendingRefundCents: sql<number>`(
            select coalesce(sum(${directOrderRefunds.amountCents}), 0)::int
            from ${directOrderRefunds}
            where ${directOrderRefunds.orderId} = ${directOrders.id}
              and ${inArray(directOrderRefunds.status, [...openDirectRefundStatuses])}
          )`,
          capturedAt: directOrders.capturedAt,
          paymentIntentId: paymentOrders.providerPublicId,
          createdAt: directOrders.createdAt,
        })
        .from(directOrders)
        .leftJoin(printFulfillments, eq(printFulfillments.printRequestId, directOrders.actionId))
        .leftJoin(
          printFulfillmentCosts,
          eq(printFulfillmentCosts.printRequestId, printFulfillments.printRequestId),
        )
        .leftJoin(paymentOrders, eq(paymentOrders.orderId, directOrders.paymentOrderId))
        .leftJoin(directOrderWalletRelease, directOrderWalletReleaseMatch)
        .where(authorId ? eq(directOrders.authorId, authorId) : undefined)
        .orderBy(desc(directOrders.createdAt))
        .limit(100);
      const [customer] = authorId
        ? await db
            .select({
              authorId: authors.authorId,
              displayName: authors.displayName,
              email: authors.email,
              eligible: sql<boolean>`${accountAvailable()} and ${authors.clerkUserId} !~* '^mock'`,
            })
            .from(authors)
            .where(eq(authors.authorId, authorId))
        : [];
      const wallet = customer && authorId ? await getDirectBalance(authorId) : null;
      const ledger = authorId
        ? await db
            .select({
              at: directWalletLedger.createdAt,
              amountCents: directWalletLedger.amountCents,
              kind: directWalletLedger.kind,
              orderId: directWalletLedger.orderId,
            })
            .from(directWalletLedger)
            .where(eq(directWalletLedger.authorId, authorId))
            .orderBy(desc(directWalletLedger.createdAt))
            .limit(100)
        : [];
      return Response.json(
        {
          orders: orders.map(({ capturedAt, paymentIntentId, walletReleaseCents, ...order }) => ({
            ...order,
            walletReturnedCents: order.convertedCents + (walletReleaseCents ?? 0),
            refundableCents:
              capturedAt &&
              paymentIntentId &&
              !order.convertedCents &&
              (order.status === 'ready' || order.status === 'consumed')
                ? Math.max(0, order.stripeCents - order.refundedCents - order.pendingRefundCents)
                : 0,
          })),
          customer: customer ?? null,
          wallet,
          ledger,
          prices: DIRECT_PRICES,
          print: DIRECT_PRINT_PRICES,
          ground: DIRECT_PRINT_GROUND_CENTS,
          extraChapter: DIRECT_PRINT_EXTRA_CHAPTER_CENTS,
        },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    if (cmd.operation === 'refund') return Response.json(await refundExternalDirectOrder(cmd));
    if (cmd.operation === 'failedEdit') {
      const [job] = await db
        .select()
        .from(directEditJobs)
        .where(eq(directEditJobs.jobId, cmd.jobId));
      if (!job || job.status !== 'pending' || Date.now() - job.createdAt.getTime() < 3600000)
        throw new DirectPaymentError('not_stale');
      await finishDirectEditJob({ jobId: cmd.jobId, status: 'failed' });
      return Response.json({ ok: true });
    }
    const receipt = await db.transaction(async (tx) => {
      const [subject] = await tx
        .select({ id: authors.authorId })
        .from(authors)
        .where(eq(authors.authorId, cmd.authorId));
      if (!subject) throw new DirectPaymentError('account_unavailable');
      await lockDirectAuthor(tx, cmd.authorId);
      const [author] = await tx
        .select()
        .from(authors)
        .where(and(eq(authors.authorId, cmd.authorId), accountAvailable()));
      if (!author || author.accountClosedAt || /^mock/i.test(author.clerkUserId))
        throw new DirectPaymentError('account_unavailable');
      await applyWalletEntry(tx, {
        authorId: cmd.authorId,
        amountCents: cmd.amountCents,
        kind: 'grant',
        idempotencyKey: 'admin:' + cmd.requestKey,
      });
      const entry = await grantReceipt(tx, cmd.authorId, cmd.requestKey);
      if (!entry) throw new DirectPaymentError('grant_unconfirmed', 503);
      return entry;
    });
    return Response.json(
      { ok: true, ...receipt },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (e) {
    return e instanceof DirectPaymentError
      ? Response.json({ error: e.code }, { status: e.status })
      : Response.json({ error: 'Payment operation unavailable' }, { status: 503 });
  }
}
