import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EditChapterPage from './page';

const mockRouter = { replace: jest.fn(), push: jest.fn() };
const mockTranslate = (key: string, values?: { version?: number }) =>
  values?.version ? `${key} ${values.version}` : key;
const mockFetch = jest.fn();

jest.mock('@clerk/nextjs', () => ({ useUser: () => ({ user: { id: 'editor' } }) }));
jest.mock('next-intl', () => ({ useTranslations: () => mockTranslate }));
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useParams: () => ({ storyId: 'storybook', chapterNumber: '1', locale: 'pt-PT' }),
}));
jest.mock('@/components/AITextStoryEditor', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/AIImageEditor', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/chapter-editor/ChapterEditor', () => ({
  __esModule: true,
  default: function MockChapterEditor({
    chapterTitle,
    initialContent,
    readOnly,
  }: {
    chapterTitle: string;
    initialContent: string;
    readOnly?: boolean;
  }) {
    const [title, setTitle] = useState(chapterTitle);
    return (
      <>
        {readOnly ? (
          <h2>{title}</h2>
        ) : (
          <>
            <input
              aria-label="titlePlaceholder"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <button type="button">saveButton</button>
            <button type="button">toolbar.aiEdit</button>
          </>
        )}
        <div contentEditable={!readOnly} suppressContentEditableWarning>
          {initialContent}
        </div>
      </>
    );
  },
}));

const latestChapter = {
  id: 'chapter-latest',
  chapterNumber: 1,
  version: 3,
  title: 'The quiet garden',
  htmlContent: '<p>The garden grew quiet.</p>',
  imageUri: null,
  imageThumbnailUri: null,
  audioUri: null,
  createdAt: '2026-12-13T10:00:00.000Z',
  updatedAt: '2026-12-13T10:00:00.000Z',
};
const firstChapter = {
  ...latestChapter,
  id: 'chapter-first',
  version: 1,
  title: 'The garden',
  htmlContent: '<p>Bees buzzed in the garden.</p>',
  hasPreviousVersion: false,
  hasNextVersion: true,
};

const originalFetch = global.fetch;

beforeEach(() => {
  global.fetch = mockFetch;
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/stories/storybook/edit') {
      return {
        ok: true,
        json: async () => ({
          success: true,
          story: { storyId: 'storybook', title: 'A story' },
          chapters: [latestChapter],
        }),
      };
    }
    if (url === '/api/stories/storybook/chapters/1/edit' && init?.method === 'PUT') {
      const { version, direction } = JSON.parse(String(init.body));
      const chapter =
        version === 3 && direction === 'previous'
          ? firstChapter
          : { ...latestChapter, hasNextVersion: false, hasPreviousVersion: true };
      return { ok: true, json: async () => ({ chapter }) };
    }
    throw new Error('Unexpected chapter edit request');
  });
});

afterEach(() => {
  global.fetch = originalFetch;
});

it('allows moving to the first saved chapter and forward without reloading or saving', async () => {
  render(<EditChapterPage />);

  const previous = await screen.findByRole('button', { name: 'undoPreviousVersion' });
  const next = screen.getByRole('button', { name: 'redoNextVersion' });
  expect(next).toBeDisabled();
  expect(await screen.findByText(latestChapter.htmlContent)).toBeVisible();

  fireEvent.click(previous);

  expect(await screen.findByRole('status')).toHaveTextContent('viewingPreviousVersion 1');
  expect(screen.getByRole('heading', { name: 'The garden' })).toBeVisible();
  expect(screen.getByText(firstChapter.htmlContent)).toHaveAttribute('contenteditable', 'false');
  expect(screen.queryByRole('button', { name: 'saveButton' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'toolbar.aiEdit' })).toBeNull();
  expect(previous).toBeDisabled();
  expect(next).toBeEnabled();

  fireEvent.click(next);

  await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  expect(next).toBeDisabled();
  expect(screen.getByText(latestChapter.htmlContent)).toBeVisible();
  expect(mockFetch.mock.calls.map(([, options]) => options?.method)).toEqual([
    undefined,
    'PUT',
    'PUT',
  ]);
});

it('preserves the latest unsaved chapter title when returning directly from history', async () => {
  render(<EditChapterPage />);

  const titleField = await screen.findByRole('textbox', { name: 'titlePlaceholder' });
  fireEvent.change(titleField, { target: { value: 'An unsaved title' } });
  fireEvent.click(screen.getByRole('button', { name: 'undoPreviousVersion' }));

  fireEvent.click(await screen.findByRole('button', { name: 'backToLatestVersion' }));

  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'titlePlaceholder' })).toHaveValue('An unsaved title');
  expect(mockFetch).toHaveBeenCalledTimes(2);
});
