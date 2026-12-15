import type { LeafCondition, SurveyDefinitionInput } from '@/lib/surveys/definition-schema';
import { payingCreatorV5 } from './paying_creator.v5';
import { surveyText as t } from './survey-text';

const currentCheckout: LeafCondition = { question: 'C00', operator: 'equals', value: 'current' };

export const payingCreatorV6: SurveyDefinitionInput = {
  ...payingCreatorV5,
  version: 6,
  purpose:
    'Understand purchase motivation, checkout clarity, the perceived value of paid formats and what would encourage another purchase.',
  description: t(
    'You’ve made a purchase on Mythoria. We’d love to know how it went and what could make it easier next time.',
    'Fez uma compra no Mythoria. Gostávamos de saber como correu e o que poderia facilitar a próxima compra.',
    'Has hecho una compra en Mythoria. Nos gustaría saber cómo te fue y qué podría hacer más fácil la próxima.',
    'Vous avez effectué un achat sur Mythoria. Nous aimerions savoir comment il s’est passé et ce qui pourrait faciliter votre prochain achat.',
    'Du hast bei Mythoria etwas gekauft. Wir möchten wissen, wie es lief und was deinen nächsten Kauf einfacher machen würde.',
  ),
  questions: [
    {
      id: 'C00',
      type: 'single_choice',
      dimension: 'current_checkout_experience',
      required: true,
      label: t(
        'Have you used the current checkout to pay for a specific Mythoria product in euros?',
        'Já usou o processo de compra atual para pagar em euros um produto específico do Mythoria?',
        '¿Has usado el proceso de compra actual para pagar en euros un producto concreto de Mythoria?',
        'Avez-vous utilisé le parcours d’achat actuel pour payer en euros un produit précis de Mythoria ?',
        'Hast du im aktuellen Bezahlvorgang ein bestimmtes Mythoria-Produkt in Euro bezahlt?',
      ),
      options: [
        { id: 'current', label: t('Yes', 'Sim', 'Sí', 'Oui', 'Ja') },
        { id: 'past', label: t('No', 'Não', 'No', 'Non', 'Nein') },
        {
          id: 'unsure',
          label: t(
            'I don’t remember',
            'Não me lembro',
            'No lo recuerdo',
            'Je ne m’en souviens pas',
            'Ich weiß es nicht mehr',
          ),
        },
      ],
    },
    ...payingCreatorV5.questions.map((question) => {
      if (!question.options) return question;
      switch (question.id) {
        case 'C02':
          return {
            ...question,
            visibleWhen: currentCheckout,
            label: t(
              'How easy was it to complete your most recent purchase?',
              'Foi fácil concluir a sua compra mais recente?',
              '¿Te resultó fácil completar tu compra más reciente?',
              'Vous a-t-il été facile de finaliser votre dernier achat ?',
              'Wie einfach war es, deinen letzten Kauf abzuschließen?',
            ),
          };
        case 'C03':
          return {
            ...question,
            visibleWhen: currentCheckout,
            label: t(
              'What, if anything, was unclear at checkout?',
              'O que não ficou claro durante a compra, se houve alguma dúvida?',
              '¿Hubo algo que no te quedó claro al pagar?',
              'Qu’est-ce qui, le cas échéant, vous a semblé peu clair lors du paiement ?',
              'Was war beim Bezahlen unklar, falls überhaupt etwas?',
            ),
            options: [
              {
                id: 'balance_applied',
                label: t(
                  'How much of my balance was applied.',
                  'Quanto do meu saldo foi usado.',
                  'Cuánto saldo se aplicó.',
                  'Le montant déduit de mon solde.',
                  'Wie viel von meinem Guthaben eingesetzt wurde.',
                ),
              },
              {
                id: 'order_total',
                label: t(
                  'The total price of the order.',
                  'O preço total da encomenda.',
                  'El precio total del pedido.',
                  'Le prix total de la commande.',
                  'Der Gesamtpreis der Bestellung.',
                ),
              },
              {
                id: 'amount_payable',
                label: t(
                  'How much I needed to pay at checkout.',
                  'Quanto tinha de pagar no momento da compra.',
                  'Cuánto tenía que pagar en ese momento.',
                  'Le montant à régler au moment du paiement.',
                  'Welchen Betrag ich beim Kauf noch bezahlen musste.',
                ),
              },
              ...question.options.filter(
                (option) => option.id !== 'credits_needed' && option.id !== 'total_cost',
              ),
            ],
          };
        case 'C05Z':
          return {
            ...question,
            options: question.options.map((option) =>
              option.id === 'credits_unsure'
                ? {
                    id: 'next_purchase_unclear',
                    label: t(
                      'I’m not sure what I would buy next.',
                      'Não tenho a certeza do que compraria a seguir.',
                      'No sé qué compraría después.',
                      'Je ne sais pas ce que j’achèterais ensuite.',
                      'Ich weiß nicht, was ich als Nächstes kaufen würde.',
                    ),
                  }
                : option,
            ),
          };
        case 'C09':
          return {
            ...question,
            options: question.options.filter((option) => option.id !== 'credits'),
          };
        default:
          return question;
      }
    }),
  ],
};
