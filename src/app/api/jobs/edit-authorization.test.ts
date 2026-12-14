/** @jest-environment node */
import { NextRequest } from 'next/server';
import { db } from '@/db';
import { aiEditService, authorService, chapterService, storyService } from '@/db/services';
import { getCurrentAuthor } from '@/lib/auth';
import { isDirectPaymentsEnabled, spendDirectEntitlement } from '@/lib/direct-payments';
import { sgwFetch } from '@/lib/sgw-client';
import { POST as synchronousStoryEdit } from '../story-edit/route';
import { POST as imageEdit } from './image-edit/route';
import { POST as textEdit } from './text-edit/route';
import { POST as translateText } from './translate-text/route';

const mockCollaborators = jest.fn();

jest.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'clerk-collaborator' }) }));
jest.mock('@/lib/auth', () => ({ getCurrentAuthor: jest.fn() }));
jest.mock('@/db', () => ({
  db: {
    select: jest.fn(() => ({ from: () => ({ where: () => ({ limit: mockCollaborators }) }) })),
    transaction: jest.fn(),
  },
}));
jest.mock('@/db/services', () => ({
  storyService: { getStoryById: jest.fn() },
  authorService: { getAuthorByClerkId: jest.fn() },
  aiEditService: { checkEditPermission: jest.fn(), recordSuccessfulEdit: jest.fn() },
  chapterService: { updateChapterContent: jest.fn() },
}));
jest.mock('@/lib/direct-payments', () => ({
  isDirectPaymentsEnabled: jest.fn(),
  spendDirectEntitlement: jest.fn(),
}));
jest.mock('@/lib/sgw-client', () => ({ sgwFetch: jest.fn() }));
jest.mock('@/config/environment', () => ({
  getEnvironmentConfig: () => ({ storyGeneration: { workflowUrl: 'https://workflow.example' } }),
}));

const storyId = '00000000-0000-4000-8000-000000000001';
const actor = { authorId: 'collaborator' } as NonNullable<
  Awaited<ReturnType<typeof getCurrentAuthor>>
>;
const story = { storyId, authorId: 'owner', features: {} } as Awaited<
  ReturnType<typeof storyService.getStoryById>
>;

function editRequest(path: string) {
  return new NextRequest(`https://mythoria.pt${path}`, {
    method: 'POST',
    body: JSON.stringify({
      storyId,
      chapterNumber: 1,
      scope: 'chapter',
      imageType: 'chapter',
      imageUrl: 'https://cdn.example/chapter.jpg',
      userRequest: 'Polish this chapter.',
    }),
  });
}

describe.each([
  { path: '/api/story-edit', handle: synchronousStoryEdit },
  { path: '/api/jobs/image-edit', handle: imageEdit },
  { path: '/api/jobs/text-edit', handle: textEdit },
  { path: '/api/jobs/translate-text', handle: translateText },
])('$path edit authorization', ({ path, handle }) => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(authorService.getAuthorByClerkId).mockResolvedValue(actor);
    jest.mocked(getCurrentAuthor).mockResolvedValue(actor);
    jest.mocked(storyService.getStoryById).mockResolvedValue(story);
    jest.mocked(isDirectPaymentsEnabled).mockReturnValue(false);
    jest.mocked(aiEditService.checkEditPermission).mockResolvedValue({
      canEdit: true,
      requiredCredits: 1,
      currentBalance: 5,
      editCount: 1,
    });
    jest.mocked(sgwFetch).mockResolvedValue(
      Response.json({
        success: true,
        jobId: 'test-job',
        editedContent: '<p>Edited chapter.</p>',
      }),
    );
  });

  it('rejects a viewer before credits or workflow dispatch', async () => {
    mockCollaborators.mockResolvedValue([{ role: 'viewer' }]);

    const response = await handle(editRequest(path));

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ success: false, error: 'Story not found' });
    expect(aiEditService.checkEditPermission).not.toHaveBeenCalled();
    expect(sgwFetch).not.toHaveBeenCalled();
    expect(chapterService.updateChapterContent).not.toHaveBeenCalled();
  });

  it('continues to dispatch legacy edits for editors', async () => {
    mockCollaborators.mockResolvedValue([{ role: 'editor' }]);

    const response = await handle(editRequest(path));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
    expect(sgwFetch).toHaveBeenCalledTimes(1);
  });

  it('requires ownership in direct payments before any reservation or dispatch', async () => {
    jest.mocked(isDirectPaymentsEnabled).mockReturnValue(true);
    mockCollaborators.mockResolvedValue([{ role: 'editor' }]);

    const response = await handle(editRequest(path));

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ success: false, code: 'story_not_found' });
    expect(mockCollaborators).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
    expect(spendDirectEntitlement).not.toHaveBeenCalled();
    expect(sgwFetch).not.toHaveBeenCalled();
  });
});
