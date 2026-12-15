import {
  defaultTreeAdapter,
  html,
  parseFragment,
  serialize,
  type DefaultTreeAdapterTypes,
} from 'parse5';
import {
  getChapterTagName,
  normalizeChapterAttributes,
  OMITTED_CHAPTER_TAGS,
} from './chapter-html-policy';

function normalizeChildren(
  children: DefaultTreeAdapterTypes.ChildNode[],
): DefaultTreeAdapterTypes.ChildNode[] {
  return children.flatMap((node): DefaultTreeAdapterTypes.ChildNode[] => {
    if (defaultTreeAdapter.isTextNode(node)) return [node];
    if (
      !defaultTreeAdapter.isElementNode(node) ||
      node.namespaceURI !== html.NS.HTML ||
      OMITTED_CHAPTER_TAGS.has(node.tagName)
    ) {
      return [];
    }

    node.childNodes = normalizeChildren(node.childNodes);

    const tagName = getChapterTagName(node.tagName);
    if (!tagName) return node.childNodes;
    node.nodeName = node.tagName = tagName;
    node.attrs = normalizeChapterAttributes(tagName, node.attrs);

    if (node.tagName === 'a' && !node.attrs.some(({ name }) => name === 'href')) {
      return node.childNodes;
    }

    // HTML parsing consumes the first newline just inside a <pre>.
    const firstChild = node.childNodes[0];
    if (
      node.tagName === 'pre' &&
      firstChild &&
      defaultTreeAdapter.isTextNode(firstChild) &&
      firstChild.value.startsWith('\n')
    ) {
      firstChild.value = `\n${firstChild.value}`;
    }

    return [node];
  });
}

export function normalizeChapterHtml(content: string): string {
  const fragment = parseFragment(content);
  fragment.childNodes = normalizeChildren(fragment.childNodes);
  return serialize(fragment);
}
