const profilePath = '/review/mythoria.pt';
export const TRUSTPILOT_PROFILE_URL = `https://www.trustpilot.com${profilePath}`;

const profileHosts = new Map([
  ['de-DE', 'de.trustpilot.com'],
  ['es-ES', 'es.trustpilot.com'],
  ['fr-FR', 'fr.trustpilot.com'],
  ['pt-PT', 'pt.trustpilot.com'],
]);

export function trustpilotProfileUrl(locale: string) {
  const host = profileHosts.get(locale);
  return host ? `https://${host}${profilePath}` : TRUSTPILOT_PROFILE_URL;
}

export function trustpilotReviewUrl(locale: string) {
  return `https://${profileHosts.get(locale) ?? 'www.trustpilot.com'}/evaluate/mythoria.pt`;
}
