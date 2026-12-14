import { and, desc, eq, gt, inArray, isNotNull, isNull, notExists, or } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import { directOrderRefunds, directOrders, productGenerationRequests, stories } from '@/db/schema';
import { sgwFetch } from '@/lib/sgw-client';

export const selfPrintFilesSchema = z
  .array(
    z.object({
      part: z.enum(['cover', 'interior']),
      href: z.url().refine((href) => {
        const url = new URL(href);
        return (
          url.origin === 'https://storage.googleapis.com' &&
          Boolean(url.searchParams.get('X-Goog-Signature')) &&
          Boolean(url.searchParams.get('generation'))
        );
      }),
    }),
  )
  .length(2)
  .refine((files) => files[0]?.part !== files[1]?.part);

export async function findSelfPrintPurchase(authorId: string, storyId: string, runId?: string) {
  const [purchase] = await db
    .select({
      runId: productGenerationRequests.runId,
      status: productGenerationRequests.status,
      deliveryStatus: productGenerationRequests.deliveryStatus,
      requestedAt: productGenerationRequests.createdAt,
      storyTitle: stories.title,
      directOrderId: directOrders.id,
    })
    .from(productGenerationRequests)
    .innerJoin(stories, eq(stories.storyId, productGenerationRequests.storyId))
    .leftJoin(
      directOrders,
      and(
        eq(directOrders.authorId, authorId),
        eq(directOrders.targetId, storyId),
        eq(directOrders.product, 'self_print'),
        eq(directOrders.actionId, productGenerationRequests.runId),
        eq(directOrders.status, 'consumed'),
        isNull(directOrders.restoredAt),
        notExists(
          db
            .select({ id: directOrderRefunds.id })
            .from(directOrderRefunds)
            .where(
              and(
                eq(directOrderRefunds.orderId, directOrders.id),
                inArray(directOrderRefunds.status, ['pending', 'requires_action', 'succeeded']),
              ),
            ),
        ),
      ),
    )
    .where(
      and(
        eq(productGenerationRequests.authorId, authorId),
        eq(productGenerationRequests.storyId, storyId),
        eq(productGenerationRequests.actionType, 'self_print'),
        ...(runId ? [eq(productGenerationRequests.runId, runId)] : []),
        isNull(productGenerationRequests.compensatedAt),
        inArray(productGenerationRequests.status, ['pending', 'queued', 'running', 'completed']),
        eq(stories.status, 'published'),
        or(eq(stories.authorId, authorId), eq(stories.isPublic, true)),
        or(
          inArray(productGenerationRequests.fundingSource, ['credits', 'survey_reward']),
          and(
            eq(productGenerationRequests.fundingSource, 'direct_payment'),
            isNotNull(directOrders.id),
          ),
        ),
      ),
    )
    .orderBy(desc(productGenerationRequests.createdAt), desc(productGenerationRequests.runId))
    .limit(1);
  return purchase ?? null;
}

export async function findRecoverableSelfPrintOrder(
  authorId: string,
  storyId: string,
  orderId: string,
) {
  const [order] = await db
    .select({
      storyTitle: stories.title,
      actionId: directOrders.actionId,
      status: directOrders.status,
      dispatchStatus: productGenerationRequests.status,
    })
    .from(directOrders)
    .innerJoin(stories, eq(stories.storyId, directOrders.targetId))
    .leftJoin(
      productGenerationRequests,
      and(
        eq(productGenerationRequests.runId, directOrders.actionId),
        eq(productGenerationRequests.authorId, authorId),
        eq(productGenerationRequests.storyId, storyId),
        eq(productGenerationRequests.actionType, 'self_print'),
        eq(productGenerationRequests.fundingSource, 'direct_payment'),
      ),
    )
    .where(
      and(
        eq(directOrders.id, orderId),
        eq(directOrders.authorId, authorId),
        eq(directOrders.targetId, storyId),
        eq(directOrders.product, 'self_print'),
        or(
          eq(directOrders.status, 'consumed'),
          and(
            eq(directOrders.status, 'ready'),
            isNotNull(directOrders.capturedAt),
            or(isNull(directOrders.expiresAt), gt(directOrders.expiresAt, new Date())),
          ),
        ),
        eq(stories.status, 'published'),
        or(eq(stories.authorId, authorId), eq(stories.isPublic, true)),
        notExists(
          db
            .select({ id: directOrderRefunds.id })
            .from(directOrderRefunds)
            .where(
              and(
                eq(directOrderRefunds.orderId, directOrders.id),
                inArray(directOrderRefunds.status, ['pending', 'requires_action', 'succeeded']),
              ),
            ),
        ),
      ),
    )
    .limit(1);
  return order ?? null;
}

export async function loadSelfPrintFiles(authorId: string, storyId: string, runId: string) {
  const response = await sgwFetch('/print/self-service/downloads', {
    method: 'POST',
    body: JSON.stringify({ authorId, storyId, runId }),
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Self-print files unavailable');
  return z.object({ files: selfPrintFilesSchema.nullable() }).parse(await response.json()).files;
}
