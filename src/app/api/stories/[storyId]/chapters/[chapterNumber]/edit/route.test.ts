/** @jest-environment node */
import { NextRequest } from 'next/server';
import { getCurrentAuthor } from '@/lib/auth';
import { AccessDeniedError, ensureStoryIdAccess } from '@/lib/authorization';
import { chapterService, storyService } from '@/db/services';
import { POST, PUT } from './route';

jest.mock('@/lib/auth', () => ({ getCurrentAuthor: jest.fn() }));
jest.mock('@/lib/authorization', () => ({
  AccessDeniedError: class AccessDeniedError extends Error {},
  ensureStoryIdAccess: jest.fn(),
}));
jest.mock('@/db/services', () => ({
  chapterService: {
    getChaptersByStory: jest.fn(),
    getStoryChapter: jest.fn(),
    createChapter: jest.fn(),
  },
  storyService: { updateStory: jest.fn() },
}));

function chapter(version: number, chapterNumber = 1) {
  return {
    id: `${chapterNumber}-${version}`,
    storyId: 'storybook',
    authorId: 'author',
    chapterNumber,
    version,
    title: `Title ${version}`,
    htmlContent: `<p>Version ${version}</p>`,
    imageUri: `https://example.com/${version}.png`,
    imageThumbnailUri: null,
    audioUri: null,
    createdAt: new Date('2026-12-13T10:00:00Z'),
    updatedAt: new Date('2026-12-13T10:00:00Z'),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest
    .mocked(getCurrentAuthor)
    .mockResolvedValue({ authorId: 'author' } as NonNullable<
      Awaited<ReturnType<typeof getCurrentAuthor>>
    >);
  jest
    .mocked(ensureStoryIdAccess)
    .mockResolvedValue({ features: {} } as Awaited<ReturnType<typeof ensureStoryIdAccess>>);
  jest
    .mocked(chapterService.getChaptersByStory)
    .mockResolvedValue([chapter(4), chapter(2, 2), chapter(1), chapter(7)]);
});

it.each([
  { direction: 'previous', version: 7, target: 4, hasPrevious: true, hasNext: true },
  { direction: 'previous', version: 4, target: 1, hasPrevious: false, hasNext: true },
  { direction: 'next', version: 1, target: 4, hasPrevious: true, hasNext: true },
  { direction: 'next', version: 4, target: 7, hasPrevious: true, hasNext: false },
  { direction: undefined, version: 4, target: 4, hasPrevious: true, hasNext: true },
])('reads version $target from $version with direction $direction', async (testCase) => {
  const { direction, version, target, hasPrevious, hasNext } = testCase;
  const response = await PUT(
    new NextRequest('https://mythoria.pt/api/stories/storybook/chapters/1/edit', {
      method: 'PUT',
      body: JSON.stringify({ version, direction }),
    }),
    { params: Promise.resolve({ storyId: 'storybook', chapterNumber: '1' }) },
  );

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    success: true,
    chapter: {
      version: target,
      title: `Title ${target}`,
      imageUri: `https://example.com/${target}.png`,
      hasPreviousVersion: hasPrevious,
      hasNextVersion: hasNext,
    },
  });
  expect(ensureStoryIdAccess).toHaveBeenCalledWith('storybook', 'author', 'edit');
  expect(chapterService.createChapter).not.toHaveBeenCalled();
  expect(storyService.updateStory).not.toHaveBeenCalled();
});

it.each([
  { method: 'PUT', handler: PUT },
  { method: 'POST', handler: POST },
])('requires edit permission before accessing chapter data via $method', async (testCase) => {
  const { method, handler } = testCase;
  jest.mocked(ensureStoryIdAccess).mockRejectedValueOnce(new AccessDeniedError());

  const response = await handler(
    new NextRequest('https://mythoria.pt/api/stories/storybook/chapters/1/edit', {
      method,
      body: JSON.stringify({ version: 4, title: 'Title', htmlContent: '<p>Text</p>' }),
    }),
    { params: Promise.resolve({ storyId: 'storybook', chapterNumber: '1' }) },
  );

  expect(response.status).toBe(404);
  expect(ensureStoryIdAccess).toHaveBeenCalledWith('storybook', 'author', 'edit');
  expect(chapterService.getChaptersByStory).not.toHaveBeenCalled();
  expect(chapterService.getStoryChapter).not.toHaveBeenCalled();
  expect(chapterService.createChapter).not.toHaveBeenCalled();
  expect(storyService.updateStory).not.toHaveBeenCalled();
});

it('saves a normalized next chapter version when edit access is granted', async () => {
  const saved = {
    ...chapter(8),
    htmlContent: '<p class="mb-2">One <strong>small</strong> step.<br>Two steps.</p>',
  };
  jest.mocked(chapterService.getStoryChapter).mockResolvedValueOnce(chapter(7));
  jest.mocked(chapterService.createChapter).mockResolvedValueOnce(saved);

  const response = await POST(
    new NextRequest('https://mythoria.pt/api/stories/storybook/chapters/1/edit', {
      method: 'POST',
      body: JSON.stringify({
        title: saved.title,
        htmlContent:
          '<p class="mb-2 imported" align="center" style="text-align: start; margin: 20px;">' +
          'One <strong>small</strong> step.<br>Two steps.',
      }),
    }),
    { params: Promise.resolve({ storyId: 'storybook', chapterNumber: '1' }) },
  );

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    success: true,
    chapter: { version: 8, htmlContent: saved.htmlContent },
  });
  expect(ensureStoryIdAccess).toHaveBeenCalledWith('storybook', 'author', 'edit');
  expect(chapterService.createChapter).toHaveBeenCalledWith(
    expect.objectContaining({
      storyId: 'storybook',
      authorId: 'author',
      htmlContent: saved.htmlContent,
      version: 8,
    }),
  );
});
