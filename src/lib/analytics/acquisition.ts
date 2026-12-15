import type { CampaignParams } from '../campaign-context';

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
