import { fireEvent, render, screen } from '@testing-library/react';
import { useParams, useRouter } from 'next/navigation';
import mockPublicStoryPage from '@/messages/pt-PT/PublicStoryPage.json';
import mockStoryReader from '@/messages/pt-PT/StoryReader.json';
import PublicChapterPage from './page';

// ts-jest does not run Next's styled-jsx compiler. Keep its marker off native DOM nodes.
jest.mock('react/jsx-runtime', () => {
  const runtime = jest.requireActual('react/jsx-runtime');
  return {
    ...runtime,
    jsx(type: unknown, props: Record<string, unknown>, key?: string) {
      if (type === 'style' && props?.jsx) {
        const styleProps = { ...props };
        delete styleProps.jsx;
        return runtime.jsx(type, styleProps, key);
      }
      return runtime.jsx(type, props, key);
    },
  };
});

jest.mock('next/navigation', () => ({ useParams: jest.fn(), useRouter: jest.fn() }));
jest.mock('next-intl', () => ({
  useLocale: () => 'pt-PT',
  useTranslations: (namespace: string) => mockTranslators[namespace] ?? mockFallbackTranslator,
}));
jest.mock('@clerk/nextjs', () => ({
  Show: ({ children, when }: { children: React.ReactNode; when: string }) =>
    when === 'signed-out' ? children : null,
}));
jest.mock('@/components/ReadingToolbar', () => () => null);
jest.mock('@/components/QualifiedShareOpen', () => () => null);
jest.mock('@/components/PublicStoryRating', () => () => null);
jest.mock('@/components/PremiumBookReader', () => () => null);
jest.mock('@/components/product-experiments/ReaderExperiment', () => () => null);
jest.mock('@/components/self-print/SelfPrintModal', () => ({ SelfPrintModal: () => null }));
jest.mock('@/lib/product-experiments/client', () => ({ useExperimentArm: () => null }));

const slug = 'historia-de-exemplo';
const bookPath = `/pt-PT/p/${slug}`;
const chapters = [
  { id: 'one', chapterNumber: 1, title: 'O encontro', htmlContent: '<p>Primeiro capítulo</p>' },
  { id: 'two', chapterNumber: 2, title: 'A despedida', htmlContent: '<p>Último capítulo</p>' },
];
const story = { storyId: 'example-id', title: 'A história', authorName: 'Mythoria' };
const mockFallbackTranslator = (key: string) => key;
const mockTranslators: Record<string, (key: string, values?: { number?: number }) => string> = {
  StoryReader: (key, values) => {
    const message = mockStoryReader.StoryReader[key as keyof typeof mockStoryReader.StoryReader];
    return message?.replace('{number}', String(values?.number)) ?? key;
  },
  PublicStoryPage: (key) => {
    const action = key.split('.')[1] as keyof typeof mockPublicStoryPage.PublicStoryPage.actions;
    return mockPublicStoryPage.PublicStoryPage.actions[action] ?? key;
  },
};
const routerPush = jest.fn();
const fetchChapter = jest.fn();
const originalFetch = global.fetch;
const originalPath = window.location.pathname;

beforeEach(() => {
  jest
    .mocked(useRouter)
    .mockReturnValue({ push: routerPush } as unknown as ReturnType<typeof useRouter>);
  global.fetch = fetchChapter;
});

afterEach(() => {
  global.fetch = originalFetch;
  window.history.replaceState(null, '', originalPath);
  jest.resetAllMocks();
});

it('focuses each loaded chapter title and preserves the Portuguese reading route and PDF return', async () => {
  window.history.replaceState(null, '', `${bookPath}/chapter/1`);
  jest.mocked(useParams).mockReturnValue({ slug, chapterNumber: '1' });
  fetchChapter.mockResolvedValueOnce(
    Response.json({
      success: true,
      story,
      chapters,
      currentChapter: chapters[0],
    }),
  );
  const { rerender } = render(<PublicChapterPage />);

  expect(screen.getByRole('status')).toHaveTextContent('A abrir o capítulo…');
  expect(await screen.findByRole('heading', { name: 'O encontro' })).toHaveFocus();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Voltar à História' }));
  expect(routerPush).toHaveBeenLastCalledWith(bookPath);
  fireEvent.click(screen.getByRole('button', { name: 'Capítulo 2' }));
  expect(routerPush).toHaveBeenLastCalledWith(`${bookPath}/chapter/2`);

  window.history.replaceState(null, '', `${bookPath}/chapter/2`);
  jest.mocked(useParams).mockReturnValue({ slug, chapterNumber: '2' });
  fetchChapter.mockResolvedValueOnce(
    Response.json({
      success: true,
      story,
      chapters,
      currentChapter: chapters[1],
    }),
  );
  rerender(<PublicChapterPage />);

  expect(screen.getByRole('status')).toHaveTextContent('A abrir o capítulo…');
  expect(await screen.findByRole('heading', { name: 'A despedida' })).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Capítulo 1' })).toHaveTextContent('Cap. 1');
  expect(screen.getByRole('link', { name: 'Entre para descarregar os PDFs' })).toHaveAttribute(
    'href',
    `/pt-PT/sign-in?redirect=${encodeURIComponent(`${bookPath}/chapter/2`)}`,
  );
});
