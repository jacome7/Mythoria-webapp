import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { $getRoot, getNearestEditorFromDOMNode, UNDO_COMMAND } from 'lexical';
import ChapterEditor from './ChapterEditor';

jest.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));

Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
  configurable: true,
  value: () => new DOMRect(),
});
Object.defineProperties(window, {
  ClipboardEvent: { configurable: true, value: class ClipboardEvent extends Event {} },
  DragEvent: { configurable: true, value: class DragEvent extends Event {} },
});

async function paste(editable: HTMLElement, data: Record<string, string>) {
  const editor = getNearestEditorFromDOMNode(editable);
  if (!editor) throw new Error('Chapter editor is not mounted');

  act(() => {
    editable.focus();
    editor.update(() => $getRoot().selectEnd(), { discrete: true });
  });
  await act(async () => {
    fireEvent.paste(editable, {
      clipboardData: {
        files: [],
        getData: (type: string) => data[type] ?? '',
        types: Object.keys(data),
      },
    });
  });
}

function expectFormattedChapter(body: HTMLElement) {
  const paragraphs = body.querySelectorAll('p');
  expect(Array.from(paragraphs, (p) => p.textContent)).toEqual([
    'A  bold and italic\u00a0wordon the next line.',
    '',
    'The second paragraph.',
  ]);
  expect(paragraphs[0].querySelectorAll('br').length).toBeGreaterThanOrEqual(2);
  const bold = within(paragraphs[0]).getByText('bold');
  const italic = within(paragraphs[0]).getByText('and italic word');
  expect(bold.closest('b, strong')).toBeInTheDocument();
  expect(italic.closest('i, em')).toBeInTheDocument();
  expect(italic.closest('u, .underline')).toBeInTheDocument();
  expect(bold.closest<HTMLElement>('[style*="font-size"]')?.style.fontSize).toBe('1.25em');
  expect(italic.closest<HTMLElement>('[style*="font-size"]')?.style.fontSize).toBe('1.25em');
}

const styledChapter = [
  '<p class="mb-2" style="text-align: start; margin-left: 4em; line-height: 3">',
  '<span style="font-size: 1.25em; white-space: pre-wrap">',
  'A  <strong>bold</strong> <em><span style="text-decoration-line: underline">and italic&nbsp;word</span></em><br>on the next line.</span><br>',
  '</p><p><br></p><p align="center" style="padding-left: 3em">The second paragraph.</p>',
].join('');

it('drops pasted layout while preserving text formatting through saving and reopening', async () => {
  const onSave = jest.fn<void, [string, string]>();
  const original = render(<ChapterEditor chapterTitle="Chapter One" onSave={onSave} />);
  const editable = screen.getByRole('textbox', { name: 'contentPlaceholder' });
  const save = screen.getByRole('button', { name: 'saveButton' });

  expect(save).toBeDisabled();
  await paste(editable, { 'text/html': styledChapter, 'text/plain': 'unformatted fallback' });
  expectFormattedChapter(editable);
  expect(editable.querySelector('[style*="text-align"], [align]')).toBeNull();
  fireEvent.click(save);
  expect(onSave).toHaveBeenCalledTimes(1);
  const [[savedHtml, savedTitle]] = onSave.mock.calls;
  expect(savedTitle).toBe('Chapter One');
  expect(savedHtml).not.toMatch(/text-align|margin-left|padding-left|line-height|align=/);
  expect(savedHtml).toContain('<p class="mb-2">');
  expect(savedHtml).toMatch(/<u>/);
  expect(savedHtml).toContain('on the next line.</span><br></p>');

  original.unmount();
  const onContentChange = jest.fn<void, [string]>();
  render(
    <ChapterEditor
      chapterTitle={savedTitle}
      initialContent={savedHtml}
      onSave={onSave}
      onContentChange={onContentChange}
    />,
  );
  expectFormattedChapter(screen.getByRole('textbox', { name: 'contentPlaceholder' }));
  expect(onContentChange).toHaveBeenLastCalledWith(savedHtml);
  expect(screen.getByRole('button', { name: 'saveButton' })).toBeDisabled();
});

it('imports existing styled chapters without layout and keeps plain-text paste available', async () => {
  const onSave = jest.fn<void, [string, string]>();
  render(
    <ChapterEditor initialContent={styledChapter} chapterTitle="Chapter One" onSave={onSave} />,
  );
  const editable = screen.getByRole('textbox', { name: 'contentPlaceholder' });
  expectFormattedChapter(editable);
  expect(editable.querySelector('[style*="text-align"], [align]')).toBeNull();

  await paste(editable, { 'text/plain': '\nPlain paragraph.' });
  expect(editable.querySelector('p:last-child')).toHaveTextContent('Plain paragraph.');
  fireEvent.click(screen.getByRole('button', { name: 'saveButton' }));
  expect(onSave.mock.calls[0][0]).not.toMatch(/text-align|align=/);
});

it('keeps mixed legacy text and blocks and exports normalized HTML for title-only saves', () => {
  const onSave = jest.fn<void, [string, string]>();
  render(
    <ChapterEditor
      initialContent={'Before <em>the block.</em><p align="right">Inside.</p>After.'}
      chapterTitle="Chapter One"
      onSave={onSave}
    />,
  );
  const editable = screen.getByRole('textbox', { name: 'contentPlaceholder' });
  expect(Array.from(editable.querySelectorAll('p'), (p) => p.textContent)).toEqual([
    'Before the block.',
    'Inside.',
    'After.',
  ]);
  const save = screen.getByRole('button', { name: 'saveButton' });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'titlePlaceholder' }), {
    target: { value: 'A new title' },
  });
  fireEvent.click(save);
  expect(onSave).toHaveBeenCalledWith(expect.stringContaining('<p class="mb-2">'), 'A new title');
  expect(onSave.mock.calls[0][0]).not.toContain('align=');
});

it('returns to the saved state when the author undoes a paste', async () => {
  render(<ChapterEditor initialContent="<p>Original.</p>" onSave={jest.fn()} />);
  const editable = screen.getByRole('textbox', { name: 'contentPlaceholder' });
  const save = screen.getByRole('button', { name: 'saveButton' });
  expect(save).toBeDisabled();
  await paste(editable, { 'text/html': '<p style="text-align: start">Changed.</p>' });
  expect(save).toBeEnabled();

  await act(async () => {
    getNearestEditorFromDOMNode(editable)?.dispatchCommand(UNDO_COMMAND, undefined);
  });
  expect(editable).toHaveTextContent('Original.');
  expect(editable).not.toHaveTextContent('Changed.');
  expect(save).toBeDisabled();
});
