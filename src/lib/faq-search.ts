const migrationQuestion = 'credits-why-credits';
const legacyPaymentTerms =
  /^(?:credits?|creditos?|kredite?|kreditpunkte?|credit[- ]packs?|packs?(?: de)? creditos?)$/;

function normalize(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim();
}

export function normalizeFaqMarkdown(markdown: string) {
  return markdown.replace(/(?:\\r\\n|\\n){2,}/g, '\n\n');
}

export function matchesFaq(
  entry: { faqKey?: string; title: string; contentMdx: string },
  query: string,
) {
  const search = normalize(query);
  if (!search) return true;
  if (entry.faqKey === migrationQuestion && legacyPaymentTerms.test(search)) return true;

  const visibleMarkdown = normalizeFaqMarkdown(entry.contentMdx)
    .replace(/^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm, '')
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>]+/gi, '')
    .replace(/<[^<>]+>/g, '')
    .replace(/[*_`~#]/g, '');

  return normalize(`${entry.title} ${visibleMarkdown}`).includes(search);
}
