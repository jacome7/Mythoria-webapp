import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { directEditJobs } from '@/db/schema';
import { chapterService, storyService } from '@/db/services';
import { getCurrentAuthor } from '@/lib/auth';
import {
  DirectPaymentError,
  restoreDirectEntitlement,
  spendDirectEntitlement,
} from '@/lib/direct-payments';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';
import { sgwFetch } from '@/lib/sgw-client';

type EditJob = typeof directEditJobs.$inferSelect;
type EditProduct = EditJob['product'];
const editEndpoints: Record<EditProduct, string> = {
  text_edit: '/api/jobs/text-edit',
  image_edit: '/api/jobs/image-edit',
  translation: '/api/jobs/translate-text',
};
const jobTypes: Record<EditProduct, string> = {
  image_edit: 'image_edit',
  text_edit: 'text_edit',
  translation: 'text_translate',
};

const requestSchema = z.object({
  storyId: z.uuid(),
  chapterNumber: z.number().int().positive().optional(),
  scope: z.enum(['chapter', 'story']).optional(),
  directJobId: z.uuid().optional(),
});

export const terminalEditJobSchema = z.object({
  jobId: z.uuid(),
  status: z.enum(['failed', 'completed']),
  result: z.record(z.string(), z.unknown()).optional(),
});

const chapterResultSchema = z.object({
  chapterNumber: z.number().int().positive(),
  updatedHtml: z.string().min(1).optional(),
  editedContent: z.string().min(1).optional(),
  error: z.string().optional(),
});

const paymentError = (error: string, status: number) =>
  NextResponse.json({ success: false, code: error, error }, { status });
const editUnitId = (jobId: string, chapter: number) => `${jobId}:${chapter}`;

export async function getDirectEditJob(jobId: string) {
  if (!z.uuid().safeParse(jobId).success) return undefined;
  const [job] = await db.select().from(directEditJobs).where(eq(directEditJobs.jobId, jobId));
  return job;
}

export async function startDirectEditJob(request: Request, body: unknown, product: EditProduct) {
  const author = await getCurrentAuthor();
  if (!author) return paymentError('unauthorized', 401);
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) return paymentError('invalid_edit', 400);
  const key = (
    request.headers.get('idempotency-key') ??
    parsed.data.directJobId ??
    randomUUID()
  ).toLowerCase();
  const jobId = z.uuid().safeParse(key);
  if (!jobId.success) return paymentError('invalid_edit', 400);
  const { storyId, chapterNumber, scope } = parsed.data;
  const story = await storyService.getStoryById(storyId);
  if (!story || story.authorId !== author.authorId) return paymentError('story_not_found', 404);
  if (hasPremiumBookMarker(story.features)) return paymentError('incompatible_book_features', 422);

  const { directJobId: _suppliedId, ...payload } = body as Record<string, unknown>;
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify(
        Object.entries(payload).sort(([first], [second]) => first.localeCompare(second)),
      ),
    )
    .digest('hex');
  const reservation = await db
    .transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${jobId.data}))`);
      const [previous] = await tx
        .select()
        .from(directEditJobs)
        .where(eq(directEditJobs.jobId, jobId.data));
      if (previous) {
        if (
          previous.authorId !== author.authorId ||
          previous.storyId !== storyId ||
          previous.product !== product ||
          previous.requestFingerprint !== fingerprint
        ) {
          throw new DirectPaymentError('edit_request_conflict', 409);
        }
        return { job: previous, dispatch: false };
      }

      let chapterNumbers: number[];
      if (product === 'image_edit') {
        chapterNumbers = [chapterNumber ?? 0];
      } else {
        const chapters = await chapterService.getChapterTableOfContents(storyId);
        chapterNumbers = chapters
          .map((chapter) => chapter.chapterNumber)
          .filter(
            (chapter) =>
              product === 'translation' || scope === 'story' || chapter === chapterNumber,
          );
      }
      if (chapterNumbers.length === 0) throw new DirectPaymentError('chapters_not_found', 404);
      for (const chapter of chapterNumbers) {
        await spendDirectEntitlement(
          { authorId: author.authorId, product, actionId: editUnitId(jobId.data, chapter) },
          tx,
        );
      }
      const [job] = await tx
        .insert(directEditJobs)
        .values({
          jobId: jobId.data,
          authorId: author.authorId,
          storyId,
          product,
          chapterNumbers,
          requestFingerprint: fingerprint,
        })
        .returning();
      return { job, dispatch: true };
    })
    .catch((error: unknown) => {
      if (error instanceof DirectPaymentError) return paymentError(error.code, error.status);
      throw error;
    });
  if (reservation instanceof NextResponse) return reservation;
  if (!reservation.dispatch) {
    return NextResponse.json({ success: true, jobId: jobId.data });
  }

  const response = await sgwFetch(editEndpoints[product], {
    method: 'POST',
    body: JSON.stringify({ ...payload, directJobId: jobId.data }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  const result = await response?.json().catch(() => null);
  if (response?.ok && result?.success && result.jobId === jobId.data) {
    return NextResponse.json(result);
  }
  if (response && response.status >= 400 && response.status < 500) {
    await finishDirectEditJob({ jobId: jobId.data, status: 'failed' });
    return paymentError('edit_rejected', response.status);
  }
  // The workflow may have accepted the job before the response was lost. Keep the reservation
  // and return its ID so the client can poll the same job.
  return NextResponse.json({ success: true, jobId: jobId.data }, { status: 202 });
}

export async function finishDirectEditJob(input: z.infer<typeof terminalEditJobSchema>) {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(directEditJobs)
      .where(eq(directEditJobs.jobId, input.jobId))
      .for('update');
    if (!job || job.status !== 'pending') return job;

    const successful = new Set<number>();
    let result = input.result;
    if (input.status === 'completed' && result?.storyId === job.storyId) {
      if (job.product === 'image_edit') {
        if (result.success === true && typeof result.newImageUrl === 'string') {
          successful.add(job.chapterNumbers[0]);
        }
      } else {
        const chapterItems = Array.isArray(result.updatedChapters)
          ? result.updatedChapters
          : [result];
        const content = new Map<number, string>();
        for (const item of chapterItems) {
          const chapter = chapterResultSchema.safeParse(item);
          if (!chapter.success || chapter.data.error) continue;
          if (!job.chapterNumbers.includes(chapter.data.chapterNumber)) continue;
          if (job.product === 'translation') {
            successful.add(chapter.data.chapterNumber);
          } else {
            const html = chapter.data.updatedHtml || chapter.data.editedContent;
            if (html) content.set(chapter.data.chapterNumber, html);
          }
        }
        for (const [chapterNumber, html] of content) {
          await chapterService.updateChapterContent(job.storyId, chapterNumber, html, tx);
          successful.add(chapterNumber);
        }
        if (job.product === 'text_edit') {
          result =
            result.type === 'chapter_edit'
              ? { ...result, scope: 'chapter' }
              : {
                  success: successful.size > 0,
                  scope: 'story',
                  updatedChapters: job.chapterNumbers.map((chapterNumber) => ({
                    chapterNumber,
                    success: successful.has(chapterNumber),
                  })),
                  totalChapters: job.chapterNumbers.length,
                  successfulEdits: successful.size,
                  failedEdits: job.chapterNumbers.length - successful.size,
                  tokensUsed: result.tokensUsed ?? 0,
                  timestamp: new Date().toISOString(),
                };
        }
      }
    }

    for (const chapter of job.chapterNumbers) {
      if (!successful.has(chapter)) {
        await restoreDirectEntitlement(
          { authorId: job.authorId, actionId: editUnitId(job.jobId, chapter) },
          tx,
        );
      }
    }
    const [settled] = await tx
      .update(directEditJobs)
      .set({
        status: successful.size > 0 ? 'completed' : 'failed',
        result: successful.size > 0 ? result : null,
        updatedAt: new Date(),
      })
      .where(and(eq(directEditJobs.jobId, job.jobId), eq(directEditJobs.status, 'pending')))
      .returning();
    return settled;
  });
}

export function directEditJobResponse(job: EditJob, liveJob?: Record<string, unknown>) {
  return NextResponse.json(
    {
      success: true,
      job: {
        ...liveJob,
        id: job.jobId,
        type: jobTypes[job.product],
        status: job.status === 'pending' ? (liveJob?.status ?? 'pending') : job.status,
        startTime: job.createdAt,
        progress: job.status === 'completed' ? 100 : (liveJob?.progress ?? 0),
        ...(job.status === 'failed' && { error: 'Edit failed', errorCode: 'edit_failed' }),
        ...(job.status === 'completed' && { result: job.result }),
      },
    },
    { headers: { 'cache-control': 'private, no-store' } },
  );
}
