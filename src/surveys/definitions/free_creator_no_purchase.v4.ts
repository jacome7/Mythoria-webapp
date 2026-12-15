import type { SurveyDefinitionInput } from '@/lib/surveys/definition-schema';
import { freeCreatorNoPurchaseV3 } from './free_creator_no_purchase.v3';
import { surveyText as t } from './survey-text';

const priceConcern = t(
  'I was unsure what I would pay.',
  'Não tinha a certeza de quanto iria pagar.',
  'No sabía cuánto tendría que pagar.',
  'Je ne savais pas combien j’allais payer.',
  'Mir war unklar, wie viel ich bezahlen würde.',
);

export const freeCreatorNoPurchaseV4: SurveyDefinitionInput = {
  ...freeCreatorNoPurchaseV3,
  version: 4,
  purpose:
    'Understand what keeps readers from a first purchase, including price clarity, available formats, checkout and perceived value.',
  questions: freeCreatorNoPurchaseV3.questions.map((question) => {
    if (!question.options) return question;
    switch (question.id) {
      case 'B04':
        return {
          ...question,
          options: question.options.map((option) =>
            option.id === 'price_credits'
              ? {
                  id: 'price_barrier',
                  label: t(
                    'The price or the way payment worked put me off.',
                    'O preço ou a forma de pagamento desencorajaram-me.',
                    'El precio o la forma de pago me echaron para atrás.',
                    'Le prix ou le fonctionnement du paiement m’a découragé.',
                    'Der Preis oder der Bezahlvorgang hat mich abgeschreckt.',
                  ),
                }
              : option,
          ),
        };
      case 'B04N':
        return {
          ...question,
          options: question.options.map((option) =>
            option.id === 'price_unsure' ? { ...option, label: priceConcern } : option,
          ),
        };
      case 'B04A':
        return {
          ...question,
          visibleWhen: {
            any: [
              { question: 'B04', operator: 'equals', value: 'price_barrier' },
              { question: 'B04N', operator: 'equals', value: 'price_unsure' },
            ],
          },
          options: question.options.map((option) => {
            if (option.id === 'minimum_pack')
              return {
                id: 'included_items',
                label: t(
                  'I wasn’t sure what the price included.',
                  'Não tinha a certeza do que estava incluído no preço.',
                  'No sabía qué incluía el precio.',
                  'Je ne savais pas ce que le prix incluait.',
                  'Mir war unklar, was im Preis enthalten war.',
                ),
              };
            if (option.id === 'credits_needed') return { id: 'amount_due', label: priceConcern };
            return option;
          }),
        };
      case 'B07':
        return {
          ...question,
          options: question.options.filter((option) => option.id !== 'credits'),
        };
      default:
        return question;
    }
  }),
};
