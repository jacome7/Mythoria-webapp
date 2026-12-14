/** @jest-environment node */
import { NextRequest } from 'next/server';
import { getCurrentAuthor } from '@/lib/auth';
import { AccessDeniedError, ensureStoryIdAccess } from '@/lib/authorization';
import { chapterService, storyService } from '@/db/services';
import { GET, PATCH } from './route';

jest.mock('@/lib/auth', () => ({ getCurrentAuthor: jest.fn() }));
jest.mock('@/lib/authorization', () => ({
  AccessDeniedError: class AccessDeniedError extends Error {},
  ensureStoryIdAccess: jest.fn(),
}));
jest.mock('@/db/services', () => ({
  chapterService: { getStoryChapters: jest.fn() },
  storyService: { updateStory: jest.fn() },
}));

const story = { storyId: 'storybook', features: {}, title: 'The Story' } as Awaited<
  ReturnType<typeof ensureStoryIdAccess>
>;
const context = { params: Promise.resolve({ storyId: story.storyId }) };
const editUrl = 'https://mythoria.pt/api/stories/storybook/edit';

beforeEach(() => {
  jest.clearAllMocks();
  jest
    .mocked(getCurrentAuthor)
    .mockResolvedValue({ authorId: 'author' } as NonNullable<
      Awaited<ReturnType<typeof getCurrentAuthor>>
    >);
});

it('keeps the existing read permission for the latest story snapshot', async () => {
  jest.mocked(ensureStoryIdAccess).mockResolvedValueOnce(story);
  jest.mocked(chapterService.getStoryChapters).mockResolvedValueOnce([]);

  const response = await GET(new NextRequest(editUrl), context);

  expect(response.status).toBe(200);
  expect(ensureStoryIdAccess).toHaveBeenCalledWith(story.storyId, 'author');
  expect(await response.json()).toMatchObject({ success: true, story: { title: story.title } });
});

it('rejects story metadata writes when edit access is denied', async () => {
  jest.mocked(ensureStoryIdAccess).mockRejectedValueOnce(new AccessDeniedError());

  const response = await PATCH(
    new NextRequest(editUrl, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Updated title' }),
    }),
    context,
  );

  expect(response.status).toBe(404);
  expect(ensureStoryIdAccess).toHaveBeenCalledWith(story.storyId, 'author', 'edit');
  expect(storyService.updateStory).not.toHaveBeenCalled();
});

it.each([
  { audience: '', stored: null },
  { audience: null, stored: null },
  { audience: undefined, stored: undefined },
  { audience: 'children_3-6', stored: 'children_3-6' },
])('saves a title when the submitted audience is $audience', async ({ audience, stored }) => {
  jest.mocked(ensureStoryIdAccess).mockResolvedValueOnce({ ...story, targetAudience: null });
  const updatedStory = { ...story, title: 'Updated title' };
  jest
    .mocked(storyService.updateStory)
    .mockResolvedValueOnce(updatedStory as Awaited<ReturnType<typeof storyService.updateStory>>);

  const response = await PATCH(
    new NextRequest(editUrl, {
      method: 'PATCH',
      body: JSON.stringify({ title: updatedStory.title, targetAudience: audience }),
    }),
    context,
  );

  expect(response.status).toBe(200);
  expect(storyService.updateStory).toHaveBeenCalledWith(
    story.storyId,
    expect.objectContaining({ title: updatedStory.title, updatedAt: expect.any(Date) }),
  );
  expect(jest.mocked(storyService.updateStory).mock.calls[0][1].targetAudience).toBe(stored);
  expect(await response.json()).toMatchObject({ success: true, story: updatedStory });
});

it.each(['{"targetAudience":"everyone"}', '{"targetAudience":7}', '{"title":null}', '{'])(
  'rejects invalid story metadata %s before the database update',
  async (body) => {
    jest.mocked(ensureStoryIdAccess).mockResolvedValueOnce(story);

    const response = await PATCH(new NextRequest(editUrl, { method: 'PATCH', body }), context);

    expect(response.status).toBe(400);
    expect(storyService.updateStory).not.toHaveBeenCalled();
  },
);
