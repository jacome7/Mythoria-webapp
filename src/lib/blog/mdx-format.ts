/** Normalize nonbreaking indentation pasted before standalone JSX elements. */
export function normalizeMdxIndentation(source: string): string {
  return source.replace(/^[\t \u00a0]*(?=<\/?[A-Za-z])/gm, (indentation) =>
    indentation.replace(/\u00a0/g, ' '),
  );
}
