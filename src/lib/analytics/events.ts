import { getLandingPageBySlug } from '@/content/landing-pages';
import { SUPPORTED_LOCALES } from '@/config/locales';
import { isValidIntent } from '@/constants/intents';
import { isStoryTemplateId } from '@/lib/story-templates/ids';
import { sanitizeAnalyticsPathname, sanitizeVendorPublicPath } from './page-context';
import { isStoryShareMethod, isStoryShareScope } from './story-share';
import { safeAcquisition } from './acquisition';
import { DIRECT_ECOMMERCE_ITEMS, isDirectEcommerceItemId } from './ecommerce';

export const GA4_EVENT_NAMES = [
  'trustpilot_section_view',
  'trustpilot_profile_click',
  'trustpilot_review_click',
  'trustpilot_collector_loaded',
  'trustpilot_collector_error',
  'page_view',
  'sign_up_started',
  'sign_up',
  'login',
  'landing_cta_click',
  'landing_page_view',
  'landing_section_view',
  'supportive_story_page_view',
  'challenge_selected',
  'sample_chapter_open',
  'sample_book_open',
  'sample_audio_start',
  'sample_audio_complete',
  'story_creation_started',
  'story_step_viewed',
  'story_step_completed',
  'story_template_selected',
  'story_guide_question',
  'story_guide_answer',
  'story_generation_attempted',
  'story_generation_requested',
  'story_generation_completed',
  'story_generation_failed',
  'self_print_requested',
  'self_print_completed',
  'self_print_failed',
  'audiobook_generation_requested',
  'audiobook_generation_completed',
  'audiobook_generation_failed',
  'print_order_requested',
  'view_item_list',
  'view_item',
  'add_shipping_info',
  'print_quote_view',
  'checkout_error',
  'select_item',
  'add_to_cart',
  'remove_from_cart',
  'begin_checkout',
  'purchase',
  'refund',
  'share',
  'story_share_open',
  'story_share_qualified_open',
  'creation_outline_accepted',
  'creation_input_retained',
  'earn_virtual_currency',
  'audiobook_interaction',
  'paid_action',
  'survey_opened',
  'survey_started',
  'survey_question_answered',
  'survey_submitted',
  'survey_reward_selected',
  'survey_reward_redeemed',
  'survey_reward_failed',
] as const;

export type GA4EventName = (typeof GA4_EVENT_NAMES)[number];

const EVENT_NAMES = new Set<string>(GA4_EVENT_NAMES);
type Validator = (value: unknown) => boolean;

const oneOf =
  (...allowed: string[]): Validator =>
  (value) =>
    typeof value === 'string' && allowed.includes(value);
const nonnegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000_000;
const flag: Validator = (value) => typeof value === 'boolean';
const stepNumber: Validator = (value) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5;
const reference: Validator = (value) =>
  typeof value === 'string' && /^(?:[a-f0-9]{12}|[a-f0-9]{32})$/.test(value);
const transaction: Validator = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const landingSlug: Validator = (value) =>
  typeof value === 'string' && Boolean(getLandingPageBySlug(value));
const locale: Validator = (value) => typeof value === 'string' && SUPPORTED_LOCALES.includes(value);
const pathname: Validator = (value) =>
  typeof value === 'string' &&
  !/^\/[^/]+\/(?:sign-in|sign-up|auth)(?:\/|$)/.test(value) &&
  sanitizeAnalyticsPathname(value) === value;
const publicPathname: Validator = (value) =>
  typeof value === 'string' && sanitizeVendorPublicPath(value) === value;

const common = { primary_intent: isValidIntent };
const step = { step_number: stepNumber };
const template = { template_id: isStoryTemplateId };
const landing = {
  landing_slug: landingSlug,
  locale,
  variant: oneOf('default', 'control', 'treatment'),
};
const share = {
  content_type: oneOf('story'),
  item_id: reference,
  story_share_method: isStoryShareMethod,
  story_share_scope: isStoryShareScope,
  story_share_item_id: reference,
};
const assist = {
  story_share_method: isStoryShareMethod,
  story_share_scope: isStoryShareScope,
  story_share_item_id: reference,
  story_share_attribution: oneOf('within_30d'),
};
const identityFreeRun = {
  item_id: reference,
  run_ref: reference,
  workflow_ref: reference,
  print_request_ref: reference,
  landing_slug: landingSlug,
  credits_spent: nonnegative,
  funding_source: oneOf('direct_payment', 'survey_reward'),
  duration_seconds: nonnegative,
  action_type: oneOf(
    'ebook',
    'audiobook',
    'print',
    'self_print',
    'ai_edit',
    'audiobook_generation',
  ),
  failure_code: oneOf(
    'auth_error',
    'chapter_persistence_race',
    'delivery_failed',
    'incomplete_output',
    'invalid_input',
    'pdf_generation_failed',
    'provider_error',
    'qa_failed',
    'quota_exhausted',
    'rate_limited',
    'safety_blocked',
    'storage_failed',
    'timeout',
    'unknown_failure',
  ),
  failure_stage: oneOf(
    'outline',
    'writing',
    'illustration',
    'audio',
    'print',
    'delivery',
    'unknown',
  ),
  ...assist,
};
const commerceItem = {
  item_id: (value: unknown) =>
    isDirectEcommerceItemId(value) ||
    (typeof value === 'string' && /^credit_package_[a-zA-Z0-9_-]{1,40}$/.test(value)),
  item_brand: oneOf('Mythoria'),
  price: nonnegative,
  quantity: (value: unknown) => nonnegative(value) && Number.isInteger(value) && value > 0,
  discount: nonnegative,
};
const commerce = {
  currency: oneOf('EUR', 'USD', 'GBP', 'CAD', 'AUD', 'BRL', 'CHF'),
  value: nonnegative,
  credits_purchased: nonnegative,
};
const method = oneOf(
  'email',
  'apple',
  'facebook',
  'github',
  'google',
  'microsoft',
  'social',
  'lead_session',
  'unknown',
);
const sample = { ...landing };
const printFormat = oneOf('softcover', 'hardcover', 'square');
const shippingTier = oneOf('mail', 'ground');
const schemaVersion: Validator = (value) => value === 2 || value === '2';
const reward = { reward_type: oneOf('audiobook', 'self_print', 'audiobook_generation') };
const trustpilot = { placement: oneOf('community', 'footer', 'pricing', 'hero'), locale };
const events: Record<GA4EventName, Record<string, Validator>> = {
  trustpilot_section_view: trustpilot,
  trustpilot_profile_click: trustpilot,
  trustpilot_review_click: trustpilot,
  trustpilot_collector_loaded: trustpilot,
  trustpilot_collector_error: trustpilot,
  page_view: {},
  sign_up_started: { method },
  sign_up: { method, landing_path: publicPathname, landing_slug: landingSlug, ...assist },
  login: { method },
  landing_cta_click: {
    ...landing,
    cta_destination: pathname,
    cta_placement: oneOf(
      'hero',
      'hero_primary',
      'hero_secondary',
      'final_primary',
      'pricing_transparency',
      'professional_panel',
      'challenge_card',
      'unknown',
    ),
  },
  landing_page_view: landing,
  landing_section_view: { ...landing, section_position: nonnegative },
  supportive_story_page_view: landing,
  challenge_selected: landing,
  sample_chapter_open: sample,
  sample_book_open: sample,
  sample_audio_start: sample,
  sample_audio_complete: sample,
  story_creation_started: { ...step, user_profile_exists: flag },
  story_step_viewed: { ...step, edit_mode: flag },
  story_step_completed: {
    ...step,
    ...template,
    edit_mode: flag,
    profile_updated: flag,
    custom_author_provided: flag,
    dedication_provided: flag,
    character_count: nonnegative,
    title_provided: flag,
    place_provided: flag,
    content_type: oneOf('template', 'image', 'audio', 'text', 'document'),
  },
  story_template_selected: { ...template, template_mode: oneOf('memory', 'fiction') },
  story_guide_question: {
    ...template,
    question_depth: nonnegative,
    guide_source: oneOf('fallback', 'ai'),
    latency_ms: nonnegative,
  },
  story_guide_answer: { ...template, question_depth: nonnegative, skipped: flag },
  story_generation_attempted: { ...step, credits_spent: nonnegative },
  story_generation_requested: identityFreeRun,
  story_generation_completed: identityFreeRun,
  story_generation_failed: identityFreeRun,
  self_print_requested: identityFreeRun,
  self_print_completed: identityFreeRun,
  self_print_failed: identityFreeRun,
  audiobook_generation_requested: identityFreeRun,
  audiobook_generation_completed: identityFreeRun,
  audiobook_generation_failed: identityFreeRun,
  print_order_requested: {
    ...identityFreeRun,
    action_type: oneOf('print_order'),
    number_of_copies: nonnegative,
  },
  view_item_list: {},
  view_item: { print_format: printFormat },
  add_shipping_info: { print_format: printFormat, shipping_tier: shippingTier },
  print_quote_view: {
    print_format: printFormat,
    shipping_tier: shippingTier,
    destination_class: oneOf('pt_mainland', 'other'),
    offer_version: oneOf('christmas_2026', 'standard'),
    deadline_eligible: flag,
  },
  checkout_error: {
    item_id: isDirectEcommerceItemId,
    error_code: oneOf('quote', 'checkout', 'quote_changed', 'recovery_mismatch'),
  },
  select_item: {},
  add_to_cart: commerce,
  remove_from_cart: commerce,
  begin_checkout: { ...commerce, ...assist, transaction_id: transaction },
  purchase: {
    ...commerce,
    ...assist,
    transaction_id: transaction,
    tax: nonnegative,
    shipping: nonnegative,
    customer_type: oneOf('new', 'returning'),
  },
  refund: {
    ...commerce,
    ...assist,
    transaction_id: transaction,
    tax: nonnegative,
    shipping: nonnegative,
  },
  share: { ...share, method: isStoryShareMethod },
  story_share_open: share,
  story_share_qualified_open: {
    ...share,
    schema_version: schemaVersion,
    reader_class: oneOf('browser', 'account'),
  },
  creation_outline_accepted: {
    schema_version: schemaVersion,
    option: oneOf(
      'text',
      'photo',
      'audio',
      'guide',
      'template',
      'document',
      'no_observed_open',
      'unknown',
    ),
    creation_route: oneOf('freeform', 'template', 'guide'),
    entry_kind: oneOf('wizard', 'direct_template', 'legacy'),
    outline_ref: reference,
    template_answer_count: (value) => nonnegative(value) && Number.isInteger(value) && value <= 100,
  },
  creation_input_retained: {
    schema_version: schemaVersion,
    input_kind: oneOf('text', 'photo', 'audio', 'guide', 'document', 'template_answer'),
    outline_ref: reference,
  },
  earn_virtual_currency: {
    virtual_currency_name: oneOf('credits'),
    credits_granted: nonnegative,
    new_balance: nonnegative,
  },
  audiobook_interaction: {
    action_type: oneOf('play', 'download'),
    chapter_index: nonnegative,
    total_chapters: nonnegative,
    interaction_type: oneOf('play_audio', 'download_audio'),
  },
  paid_action: {
    action_type: identityFreeRun.action_type,
    action_stage: oneOf('started', 'completed', 'failed'),
    credits_spent: nonnegative,
  },
  survey_opened: { survey_version: nonnegative },
  survey_started: { survey_version: nonnegative },
  survey_question_answered: { survey_version: nonnegative },
  survey_submitted: {
    survey_version: nonnegative,
    questions_answered: nonnegative,
    reward_eligible: flag,
  },
  survey_reward_selected: reward,
  survey_reward_redeemed: reward,
  survey_reward_failed: { ...reward, error_code: oneOf('generic', 'network') },
};

const ITEM_EVENTS = new Set<GA4EventName>([
  'view_item',
  'add_shipping_info',
  'view_item_list',
  'select_item',
  'add_to_cart',
  'remove_from_cart',
  'begin_checkout',
  'purchase',
  'refund',
]);

export function isGA4EventName(value: string): value is GA4EventName {
  return EVENT_NAMES.has(value);
}

function pickValidated(
  value: Record<string, unknown>,
  validators: Record<string, Validator>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(validators).flatMap(([key, valid]) =>
      valid(value[key]) ? [[key, value[key]]] : [],
    ),
  );
}

export function sanitizeAnalyticsEventParams(
  eventName: string,
  params: Record<string, unknown>,
): Record<string, unknown> | null {
  if (!isGA4EventName(eventName)) return null;
  if (eventName.startsWith('trustpilot_')) {
    const dimensions = pickValidated(params, trustpilot);
    return dimensions.placement && dimensions.locale ? dimensions : null;
  }
  const safe = pickValidated(params, { ...common, ...events[eventName] });
  if (ITEM_EVENTS.has(eventName) && Array.isArray(params.items)) {
    safe.items = params.items.slice(0, 50).flatMap((item: unknown) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
      const valid = pickValidated(item as Record<string, unknown>, commerceItem);
      const { item_id: id } = valid;
      if (!id) return [];
      const directName = isDirectEcommerceItemId(id) ? DIRECT_ECOMMERCE_ITEMS[id] : undefined;
      return [
        {
          ...valid,
          item_category: directName ? 'Services' : 'Credits',
          item_name: directName ?? 'Credits package',
        },
      ];
    });
  }
  if ((eventName === 'sign_up' || eventName === 'login') && !safe.method) return null;
  if (
    (eventName === 'view_item' || eventName === 'add_shipping_info') &&
    (!Array.isArray(safe.items) ||
      safe.items.length !== 1 ||
      !isDirectEcommerceItemId(safe.items[0].item_id) ||
      (safe.items[0].item_id === 'direct_print') !== Boolean(safe.print_format))
  )
    return null;
  if (eventName === 'add_shipping_info' && (!safe.shipping_tier || !safe.print_format)) return null;
  if (
    eventName === 'print_quote_view' &&
    (!safe.print_format ||
      !safe.shipping_tier ||
      !safe.destination_class ||
      !safe.offer_version ||
      safe.deadline_eligible === undefined)
  )
    return null;
  if (eventName === 'checkout_error' && (!safe.item_id || !safe.error_code)) return null;
  if (
    eventName === 'page_view' ||
    eventName === 'sign_up' ||
    eventName === 'begin_checkout' ||
    eventName === 'purchase' ||
    eventName === 'refund'
  ) {
    const campaign = safeAcquisition({
      utm_source: typeof params.campaign_source === 'string' ? params.campaign_source : undefined,
      utm_medium: typeof params.campaign_medium === 'string' ? params.campaign_medium : undefined,
      utm_campaign: typeof params.campaign_name === 'string' ? params.campaign_name : undefined,
    });
    Object.assign(safe, campaign);
  }
  if (
    (eventName === 'begin_checkout' || eventName === 'purchase') &&
    (!safe.currency || !Array.isArray(safe.items) || !safe.items.length)
  )
    return null;
  if (eventName === 'purchase' && (safe.value === undefined || safe.tax === undefined)) return null;
  if ((eventName === 'purchase' || eventName === 'refund') && !safe.transaction_id) return null;
  if (
    (eventName === 'story_share_open' || eventName === 'story_share_qualified_open') &&
    (!safe.story_share_method || !safe.story_share_scope || !safe.story_share_item_id)
  )
    return null;
  return safe;
}
