import type { SurveyDefinitionInput } from '@/lib/surveys/definition-schema';
import { activationNoStoryV2 } from './activation_no_story.v2';
import { surveyText as t } from './survey-text';

export const activationNoStoryV3: SurveyDefinitionInput = {
  ...activationNoStoryV2,
  version: 3,
  questions: [
    ...activationNoStoryV2.questions.map((question) =>
      question.id === 'A04' && question.options
        ? {
            ...question,
            options: question.options.map((option) =>
              option.id === 'credit_pricing'
                ? {
                    id: 'price_clarity',
                    label: t(
                      'How much the paid options cost.',
                      'Quanto custam as opções pagas.',
                      'Cuánto cuestan las opciones de pago.',
                      'Combien coûtent les options payantes.',
                      'Was die kostenpflichtigen Optionen kosten.',
                    ),
                  }
                : option,
            ),
          }
        : question,
    ),
    {
      id: 'A09',
      type: 'single_choice',
      dimension: 'first_ebook_understanding',
      required: false,
      label: t(
        'Before this survey, what did you think your free first eBook included?',
        'Antes deste inquérito, o que pensava que estava incluído no seu primeiro eBook gratuito?',
        'Antes de esta encuesta, ¿qué pensabas que incluía tu primer eBook gratis?',
        'Avant ce questionnaire, que pensiez-vous trouver dans votre premier livre numérique offert ?',
        'Was war deiner Meinung nach vor dieser Umfrage in deinem ersten kostenlosen E-Book enthalten?',
      ),
      options: [
        {
          id: 'illustrated_read_share',
          label: t(
            'A complete illustrated eBook to read online and share.',
            'Um eBook ilustrado completo para ler online e partilhar.',
            'Un eBook ilustrado completo para leer en línea y compartir.',
            'Un livre numérique illustré complet à lire en ligne et à partager.',
            'Ein vollständiges illustriertes E-Book zum Online-Lesen und Teilen.',
          ),
        },
        {
          id: 'preview',
          label: t(
            'A preview of the story.',
            'Uma prévia da história.',
            'Una vista previa de la historia.',
            'Un aperçu de l’histoire.',
            'Eine Vorschau der Geschichte.',
          ),
        },
        {
          id: 'other_formats',
          label: t(
            'An audiobook, PDF or printed copy.',
            'Um audiolivro, PDF ou exemplar impresso.',
            'Un audiolibro, PDF o ejemplar impreso.',
            'Un livre audio, un PDF ou un exemplaire imprimé.',
            'Ein Hörbuch, PDF oder gedrucktes Exemplar.',
          ),
        },
        {
          id: 'unsure',
          label: t(
            'I wasn’t sure.',
            'Não tinha a certeza.',
            'No lo tenía claro.',
            'Je ne savais pas.',
            'Ich war mir nicht sicher.',
          ),
        },
      ],
    },
  ],
};
