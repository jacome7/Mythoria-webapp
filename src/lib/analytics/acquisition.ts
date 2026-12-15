import { collectCampaignParams, type CampaignParams } from '../campaign-context';

const mediums = {
  google: ['cpc', 'organic'],
  bing: ['cpc', 'organic'],
  chatgpt: ['cpc', 'paid', 'referral'],
  newsletter: ['email'],
  facebook: ['cpc', 'paid', 'social', 'referral'],
  instagram: ['cpc', 'paid', 'social', 'referral'],
} satisfies Record<string, string[]>;

const paidLabels = {
  google: new Set([
    'SEA_PT_LivrosPersonalizados_Search_NonBrand_202607',
    'SEA_PT_AvosNetos_Search_Diaspora_202607',
    'SEA_PT_Romance_Search_AlwaysOn_202607',
    'SEA_PT_LivrosViagens_Search_202608',
    'SEA_PT_HistoriasApoio_Search_AlwaysOn_202607',
    'brand_search',
    'romance',
  ]),
  chatgpt: new Set([
    'personalized_books',
    'romance',
    'kids_adventures',
    'sports_teams',
    'grandparents',
  ]),
};

// Use the same allowlist for the first-party receipt and the first clean view.
// Prefer one explicit approved label over an appended dynamic ID, never guess
// a campaign when the URL contains conflicting labels or only a click ID.
export function landingAcquisition(
  search: URLSearchParams,
  advertisingGranted: boolean,
): CampaignParams {
  const raw = collectCampaignParams(search);
  if (search.getAll('utm_campaign').includes('story_share')) return { utm_campaign: 'story_share' };
  const result: CampaignParams = {};
  if (advertisingGranted) {
    for (const key of ['gclid', 'gbraid', 'wbraid', 'oppref'] as const) {
      const value = raw[key];
      if (value && /^[A-Za-z0-9_.~-]+$/.test(value) && search.getAll(key).length === 1)
        result[key] = value;
    }
  }
  if (
    new Set(search.getAll('utm_source')).size > 1 ||
    new Set(search.getAll('utm_medium')).size > 1
  )
    return result;
  if (
    !search.has('utm_source') &&
    !search.has('utm_medium') &&
    (result.gclid || result.gbraid || result.wbraid) &&
    !result.oppref
  ) {
    raw.utm_source = 'google';
    raw.utm_medium = 'cpc';
  }
  const fields = safeAcquisition(raw);
  if (!fields) return result;
  result.utm_source = fields.campaign_source;
  result.utm_medium = fields.campaign_medium;
  const names = new Set(
    search.getAll('utm_campaign').flatMap((utm_campaign) => {
      const name = safeAcquisition({ ...raw, utm_campaign })?.campaign_name;
      return name ? [name] : [];
    }),
  );
  if (names.size === 1) result.utm_campaign = [...names][0];
  return result;
}

export function safeAcquisition(campaign: CampaignParams) {
  const { utm_source: source, utm_medium: medium, utm_campaign: name } = campaign;
  if (
    !source ||
    !medium ||
    !Object.hasOwn(mediums, source) ||
    !mediums[source as keyof typeof mediums].includes(medium)
  )
    return undefined;
  const approvedName =
    name &&
    (medium === 'cpc' || medium === 'paid') &&
    Object.hasOwn(paidLabels, source) &&
    paidLabels[source as keyof typeof paidLabels].has(name);
  return {
    campaign_source: source,
    campaign_medium: medium,
    ...(approvedName ? { campaign_name: name } : {}),
  };
}

// One clean view in this document and consent lifetime only. No persistent storage.
let pending:
  { grant: number; path: string; fields: ReturnType<typeof safeAcquisition> } | undefined;
export function stageAcquisition(grant: number, path: string, campaign: CampaignParams) {
  pending = { grant, path, fields: safeAcquisition(campaign) };
}
export function takeAcquisition(grant: number | undefined, path: string) {
  const previous = pending;
  pending = undefined;
  return previous && previous.grant === grant && previous.path === path
    ? previous.fields
    : undefined;
}
