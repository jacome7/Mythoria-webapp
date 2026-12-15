/** @jest-environment node */
import { normalizeChapterHtml } from './chapter-html';

it('removes pasted paragraph alignment and layout while retaining inline formatting', () => {
  const content =
    '<p class="mb-2" style="text-align: start; margin-left: 32px; width: 10px" align="right">' +
    '<b><i><u><span class="font-bold" style="white-space: pre-wrap; font-size: 1.25em; ' +
    'background: red">A  word&nbsp;here</span></u></i></b><br>Another line</p>' +
    '<div style="text-align: right !important; padding: 3px"><p><br></p></div>';

  expect(normalizeChapterHtml(content)).toBe(
    '<p class="mb-2"><b><i><u><span style="white-space: pre-wrap; font-size: 1.25em;">' +
      'A  word&nbsp;here</span></u></i></b><br>Another line</p><div><p><br></p></div>',
  );
});

it('keeps pasted formatting styles used for bold, italics, and underline', () => {
  expect(
    normalizeChapterHtml(
      '<b style="font-weight: normal"><span style="FONT-WEIGHT: 700; font-style: italic;' +
        'text-decoration: underline; font-size: 12pt; font-family: Verdana">Text</span></b>',
    ),
  ).toBe(
    '<b style="font-weight: normal;"><span style="font-weight: 700; font-style: italic; ' +
      'text-decoration: underline; font-size: 12pt;">Text</span></b>',
  );
});

it('repairs malformed pasted markup without changing text or paragraph boundaries', () => {
  expect(normalizeChapterHtml('<P>First &amp; second <b>word</b><P>Last<br />line')).toBe(
    '<p>First &amp; second <b>word</b></p><p>Last<br>line</p>',
  );
});

it('removes non-content markup and attributes from a pasted fragment', () => {
  expect(
    normalizeChapterHtml(
      '<script>discard</script><style>body{display:none}</style><center><p id="copied" ' +
        'style="text-align: center" onclick="copied()">Retain <a href="javascript:copied()">' +
        'this text</a></p><svg><title>discard</title></svg></center>',
    ),
  ).toBe('<div><p>Retain this text</p></div>');
});

it('preserves chapter spacing and safe legacy links while stripping source document classes', () => {
  expect(
    normalizeChapterHtml(
      '<p class="text-center mb-2 MsoPlainText">A <a href="https://example.com/a" ' +
        'class="hidden" title="Source">source</a> and <a href="/help">help</a>.</p>',
    ),
  ).toBe(
    '<p class="mb-2">A <a href="https://example.com/a" title="Source">source</a> ' +
      'and <a href="/help">help</a>.</p>',
  );
});

it.each([
  '<p><strong>One</strong> <em>two</em><br>three&nbsp;four</p>',
  '<pre>\n\n  a\n  b</pre>',
  '<ol class="pasted" start="4"><li value="7">Seven</li></ol>',
  '<p style="text-align: start; font-size: 1.5em !important; width: 100%">Café</p>',
  '   first\n\nsecond&nbsp;   ',
  '',
])('is idempotent for %j', (content) => {
  const normalized = normalizeChapterHtml(content);
  expect(normalizeChapterHtml(normalized)).toBe(normalized);
});
