import { normalizeMdxIndentation } from './mdx-format';

it('keeps pasted JSX paragraphs as separate blocks within a details card', () => {
  const secondParagraph = '<p>See your euro balance.</p>';
  const source = `<details>
  <summary>Finance & Ops</summary>
  <div>
    <p>Read your payment history.</p>
\u00a0 \u00a0 ${secondParagraph}
  </div>
</details>`;

  expect(normalizeMdxIndentation(source)).toContain(`\n    ${secondParagraph}`);
});

it('keeps nonbreaking spaces in copy and Markdown text', () => {
  const source = 'A price of 39\u00a0€.\n\u00a0Indented words\n  <p>Original indentation</p>';
  expect(normalizeMdxIndentation(source)).toBe(source);
});
