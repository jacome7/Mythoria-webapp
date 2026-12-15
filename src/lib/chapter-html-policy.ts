const CHAPTER_TAGS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'ul',
  'ol',
  'li',
  'br',
  'hr',
  'span',
  'a',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'sub',
  'sup',
  'code',
]);

export const OMITTED_CHAPTER_TAGS = new Set([
  'script',
  'style',
  'template',
  'iframe',
  'object',
  'noscript',
]);

export function getChapterTagName(tagName: string): string | null {
  // Keep the block boundary of legacy alignment wrappers.
  if (tagName === 'center') return 'div';
  return CHAPTER_TAGS.has(tagName) ? tagName : null;
}

const TEXT_DECORATION =
  /^(?:none|underline|line-through|underline line-through|line-through underline)$/;
const TEXT_STYLES = new Map([
  [
    'font-size',
    /^(?:(?:\d+(?:\.\d+)?|\.\d+)(?:em|rem|px|pt|%)|xx-small|x-small|small|medium|large|x-large|xx-large|smaller|larger)$/,
  ],
  ['font-weight', /^(?:normal|bold|bolder|lighter|[1-9]\d{0,2}|1000)$/],
  ['font-style', /^(?:normal|italic|oblique)$/],
  ['text-decoration', TEXT_DECORATION],
  ['text-decoration-line', TEXT_DECORATION],
  ['white-space', /^(?:pre-wrap|pre-line|break-spaces)$/],
]);

function chapterTextStyles(style: string): string {
  const declarations = new Map<string, string>();
  for (const declaration of style.replace(/\/\*[\s\S]*?\*\//g, ' ').split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;

    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration
      .slice(colon + 1)
      .toLowerCase()
      .replace(/!\s*important\s*$/, '')
      .trim()
      .replace(/\s+/g, ' ');
    if (TEXT_STYLES.get(property)?.test(value)) {
      declarations.set(property, value);
    }
  }

  return Array.from(declarations, ([property, value]) => `${property}: ${value};`).join(' ');
}

function isChapterLink(value: string): boolean {
  if (!value.trim()) return false;
  try {
    const { protocol } = new URL(value, 'https://mythoria.invalid');
    return ['https:', 'http:', 'mailto:', 'tel:'].includes(protocol);
  } catch {
    return false;
  }
}

type ChapterAttribute = { name: string; value: string };

export function normalizeChapterAttributes(
  tagName: string,
  attributes: Iterable<ChapterAttribute>,
): ChapterAttribute[] {
  const normalized: ChapterAttribute[] = [];
  for (const { name, value } of attributes) {
    if (name === 'style') {
      const style = chapterTextStyles(value);
      if (style) normalized.push({ name, value: style });
    } else if (tagName === 'p' && name === 'class' && value.split(/\s+/).includes('mb-2')) {
      normalized.push({ name, value: 'mb-2' });
    } else if (tagName === 'a' && (name === 'title' || (name === 'href' && isChapterLink(value)))) {
      normalized.push({ name, value });
    } else if (tagName === 'ol' && name === 'reversed') {
      normalized.push({ name, value: '' });
    } else if (
      ((tagName === 'ol' && name === 'start') || (tagName === 'li' && name === 'value')) &&
      /^-?\d+$/.test(value)
    ) {
      normalized.push({ name, value });
    }
  }
  return normalized;
}
