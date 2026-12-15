'use client';

import { useEffect, useRef } from 'react';
import {
  $addUpdateTag,
  $createLineBreakNode,
  $createParagraphNode,
  $getRoot,
  $getSelection,
  $isBlockElementNode,
  $isEventFromEmbeddedInput,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  createCommand,
  isOnlyChildInBlockNode,
  PASTE_COMMAND,
  PASTE_TAG,
  TextNode,
  type LexicalCommand,
  type LexicalEditor,
  type EditorState,
  type ParagraphNode,
} from 'lexical';
import { $generateDOMFromNodes, $generateNodesFromDOM } from '@lexical/html';
import { HeadingNode, QuoteNode } from '@lexical/rich-text';
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import type { DOMConversionMap } from 'lexical';
import {
  getChapterTagName,
  normalizeChapterAttributes,
  OMITTED_CHAPTER_TAGS,
} from '@/lib/chapter-html-policy';

// Text size definitions
export type TextSize = 'small' | 'medium' | 'large' | 'xlarge';

export const TEXT_SIZE_OPTIONS = [
  { value: 'small' as TextSize, em: '0.875em' },
  { value: 'medium' as TextSize, em: '1em' },
  { value: 'large' as TextSize, em: '1.25em' },
  { value: 'xlarge' as TextSize, em: '1.5em' },
];

export const FORMAT_TEXT_SIZE_COMMAND: LexicalCommand<TextSize | null> = createCommand(
  'FORMAT_TEXT_SIZE_COMMAND',
);

function prepareChapterHtml(content: string): string {
  if (!content || !content.trim()) {
    return '<p><br></p>';
  }

  const trimmed = content.trim();
  const hasBlockElements = /<(p|div|h[1-6]|ul|ol|li|blockquote|pre)\b[^>]*>/i.test(trimmed);

  if (hasBlockElements) {
    return trimmed;
  }

  const hasLineBreaks = trimmed.includes('\n') || trimmed.includes('<br');

  if (hasLineBreaks) {
    const paragraphs = trimmed
      .split(/\n\s*\n/)
      .map((para) => para.replace(/\n/g, '<br>').trim())
      .filter((para) => para.length > 0)
      .map((para) => `<p>${para}</p>`)
      .join('');
    return paragraphs || '<p><br></p>';
  }

  return `<p>${trimmed}</p>`;
}

const lexicalTextConversion = TextNode.prototype.$config().text?.importDOM?.['#text'];
const INITIALIZE_CHAPTER_TAG = 'initialize-chapter-content';

const htmlImport: DOMConversionMap = {
  br: (node) =>
    isOnlyChildInBlockNode(node)
      ? null
      : { priority: 1, conversion: () => ({ node: $createLineBreakNode() }) },
  '#text': () => {
    const base = lexicalTextConversion?.();
    if (!base) return null;

    return {
      priority: 1,
      conversion: (node) => {
        const output = base.conversion(node);
        if (!output) return output;

        const getStyle = (property: string) =>
          node.parentElement
            ?.closest<HTMLElement>(`[style*="${property}:"]`)
            ?.style.getPropertyValue(property) ?? '';
        const fontSize = getStyle('font-size');
        const fontWeight = getStyle('font-weight');
        const fontStyle = getStyle('font-style');
        const decoration = getStyle('text-decoration-line') || getStyle('text-decoration');

        // Keep Lexical's text, spacing and line break conversion. Parent converters still
        // apply formatting from markup to the individual text nodes.
        const nodes = Array.isArray(output.node) ? output.node : [output.node];
        for (const text of nodes) {
          if (!$isTextNode(text)) continue;
          if (fontSize) text.setStyle(`font-size: ${fontSize}`);
          if (fontWeight === 'bold' || Number(fontWeight) >= 600) text.toggleFormat('bold');
          if (fontStyle === 'italic' || fontStyle === 'oblique') text.toggleFormat('italic');
          if (decoration.includes('underline')) text.toggleFormat('underline');
          if (decoration.includes('line-through')) text.toggleFormat('strikethrough');
        }
        return output;
      },
    };
  },
};

export const initialConfig = {
  namespace: 'ChapterEditor',
  theme: {
    text: {
      bold: 'font-bold',
      italic: 'italic',
      underline: 'underline',
    },
    paragraph: 'mb-2',
    heading: {
      h1: 'text-2xl font-bold mb-4',
      h2: 'text-xl font-bold mb-3',
      h3: 'text-lg font-bold mb-2',
    },
  },
  nodes: [HeadingNode, QuoteNode],
  html: {
    import: htmlImport,
  },
  onError: (error: Error) => {
    console.error('Lexical editor error:', error);
  },
};

function normalizeChapterDom(parent: ParentNode) {
  for (const element of Array.from(parent.children)) {
    const name = element.localName;
    if (
      element.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
      OMITTED_CHAPTER_TAGS.has(name) ||
      (name === 'br' && element.hasAttribute('data-lexical-managed-linebreak'))
    ) {
      element.remove();
      continue;
    }

    normalizeChapterDom(element);
    const tag = getChapterTagName(name);
    if (!tag) {
      element.replaceWith(...element.childNodes);
      continue;
    }

    const attributes = normalizeChapterAttributes(tag, element.attributes);
    if (tag === 'a' && !attributes.some(({ name }) => name === 'href')) {
      element.replaceWith(...element.childNodes);
      continue;
    }

    let normalized = element;
    if (tag !== name) {
      normalized = element.ownerDocument.createElement(tag);
      normalized.append(...element.childNodes);
      element.replaceWith(normalized);
    }
    for (const { name } of Array.from(normalized.attributes)) normalized.removeAttribute(name);
    for (const { name, value } of attributes) normalized.setAttribute(name, value);
  }
}

function $importChapterHtml(editor: LexicalEditor, html: string) {
  // Parse clipboard and saved HTML in an inert template before passing it to Lexical.
  const template = document.createElement('template');
  template.innerHTML = html;
  normalizeChapterDom(template.content);
  const container = document.createElement('div');
  container.append(template.content);
  return $generateNodesFromDOM(editor, container);
}

function $exportChapterHtml(editor: LexicalEditor) {
  const container = $generateDOMFromNodes(document.createElement('div'), null, editor);
  normalizeChapterDom(container);
  return container.innerHTML;
}

export function ChapterPastePlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(
    () =>
      editor.registerCommand(
        PASTE_COMMAND,
        (event) => {
          if (!('clipboardData' in event) || $isEventFromEmbeddedInput(event)) return false;
          const selection = $getSelection();
          const html = event.clipboardData?.getData('text/html');
          if (!selection || !html) return false;

          const nodes = $importChapterHtml(editor, html);
          if (!nodes.length) return false;
          event.preventDefault();
          $addUpdateTag(PASTE_TAG);
          selection.insertNodes(nodes);
          return true;
        },
        COMMAND_PRIORITY_HIGH,
      ),
    [editor],
  );

  return null;
}

export function ContentInitializationPlugin({ initialContent }: { initialContent: string }) {
  const [editor] = useLexicalComposerContext();
  const initialized = useRef(false);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    editor.update(
      () => {
        const nodes = $importChapterHtml(editor, prepareChapterHtml(initialContent));
        const root = $getRoot().clear();
        let paragraph: ParagraphNode | undefined;
        // Old chapters can mix loose text with explicit blocks. Lexical's root accepts blocks.
        for (const node of nodes) {
          if ($isBlockElementNode(node)) {
            root.append(node);
            paragraph = undefined;
          } else {
            if (!paragraph) {
              paragraph = $createParagraphNode();
              root.append(paragraph);
            }
            paragraph.append(node);
          }
        }
        if (root.isEmpty()) root.append($createParagraphNode());
      },
      { tag: INITIALIZE_CHAPTER_TAG, discrete: true },
    );
  }, [editor, initialContent]);

  return null;
}

export function ContentChangePlugin({
  onContentChange,
  onHasChanges,
}: {
  onContentChange?: (content: string) => void;
  onHasChanges: (hasChanges: boolean) => void;
}) {
  const initialHtml = useRef<string | null>(null);

  const handleChange = (editorState: EditorState, editor: LexicalEditor, tags: Set<string>) => {
    editorState.read(
      () => {
        const htmlString = $exportChapterHtml(editor);
        if (tags.has(INITIALIZE_CHAPTER_TAG)) initialHtml.current = htmlString;
        onContentChange?.(htmlString);
        onHasChanges(htmlString !== initialHtml.current);
      },
      { editor },
    );
  };

  return <OnChangePlugin ignoreSelectionChange onChange={handleChange} />;
}
