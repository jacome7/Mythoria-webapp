/** @jest-environment node */
import { randomUUID } from 'node:crypto';
import { directEditJobResponse, finishDirectEditJob } from './direct-edit-jobs';

const mockTransaction = jest.fn();
const mockRestoreEntitlement = jest.fn();
const mockUpdateChapterContent = jest.fn();

jest.mock('@/db', () => ({
  db: { transaction: (...args: unknown[]) => mockTransaction(...args) },
}));
jest.mock('@/lib/direct-payments', () => ({
  restoreDirectEntitlement: (...args: unknown[]) => mockRestoreEntitlement(...args),
}));
jest.mock('@/db/services', () => ({
  chapterService: {
    updateChapterContent: (...args: unknown[]) => mockUpdateChapterContent(...args),
  },
}));

describe('direct edit settlement', () => {
  const jobId = randomUUID();
  const authorId = randomUUID();
  const storyId = randomUUID();
  const run = { jobId, authorId, storyId, chapterNumbers: [1, 2, 3], status: 'pending' };

  beforeEach(() => jest.clearAllMocks());

  function setup(product: string) {
    let current = { ...run, product };
    const tx = {
      select: () => ({ from: () => ({ where: () => ({ for: async () => [current] }) }) }),
      update: () => ({
        set: (patch: Partial<typeof current>) => ({
          where: () => ({
            returning: async () => {
              current = { ...current, ...patch };
              return [current];
            },
          }),
        }),
      }),
    };
    mockTransaction.mockImplementation(async (operation) => operation(tx));
    return tx;
  }

  it('persists each successful chapter and restores failed allowances exactly once', async () => {
    const tx = setup('text_edit');
    const completion = {
      jobId,
      status: 'completed' as const,
      result: {
        storyId,
        type: 'full_story_edit',
        updatedChapters: [
          { chapterNumber: 1, updatedHtml: '<p>Edited</p>' },
          { chapterNumber: 2, error: 'Failed' },
          { chapterNumber: 3, updatedHtml: '<p>Also edited</p>' },
          { chapterNumber: 4, updatedHtml: '<p>Not reserved</p>' },
        ],
      },
    };

    await expect(finishDirectEditJob(completion)).resolves.toMatchObject({
      status: 'completed',
      result: { successfulEdits: 2, failedEdits: 1 },
    });
    await finishDirectEditJob(completion);
    expect(mockUpdateChapterContent.mock.calls).toEqual([
      [storyId, 1, '<p>Edited</p>', tx],
      [storyId, 3, '<p>Also edited</p>', tx],
    ]);
    expect(mockRestoreEntitlement.mock.calls).toEqual([[{ authorId, actionId: `${jobId}:2` }, tx]]);
  });

  it('uses the translation worker results even when some chapters fail', async () => {
    const tx = setup('translation');
    await expect(
      finishDirectEditJob({
        jobId,
        status: 'completed',
        result: {
          success: false,
          storyId,
          updatedChapters: [
            { chapterNumber: 1, titleTranslated: 'New chapter' },
            { chapterNumber: 2, error: 'Failed to translate' },
            { chapterNumber: 3, error: 'Failed to save' },
          ],
        },
      }),
    ).resolves.toMatchObject({ status: 'completed' });
    expect(mockUpdateChapterContent).not.toHaveBeenCalled();
    expect(mockRestoreEntitlement.mock.calls).toEqual([
      [{ authorId, actionId: `${jobId}:2` }, tx],
      [{ authorId, actionId: `${jobId}:3` }, tx],
    ]);
  });

  it('returns a stable failure code for a failed translation', async () => {
    setup('translation');
    const settled = await finishDirectEditJob({ jobId, status: 'failed' });
    expect(settled).toBeDefined();
    const response = directEditJobResponse(settled!, { error: 'Provider error details' });

    expect(await response.json()).toMatchObject({
      success: true,
      job: {
        id: jobId,
        type: 'text_translate',
        status: 'failed',
        error: 'Edit failed',
        errorCode: 'edit_failed',
      },
    });
  });
});
