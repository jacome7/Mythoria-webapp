import { getVisibleQuestions } from '@/lib/surveys/engine';
import {
  assertValidSurveyDefinition,
  validateSurveyDefinition,
} from '@/lib/surveys/validate-definition';
import { SURVEY_DEFINITIONS } from './index';
import { freeCreatorNoPurchaseV4 } from './free_creator_no_purchase.v4';
import { payingCreatorV6 } from './paying_creator.v6';

const pick = (option: string) => ({ kind: 'choice' as const, optionIds: [option] });

it.each([
  ['activation_no_story', 3],
  ['free_creator_no_purchase', 4],
  ['paying_creator', 6],
])('registers the current %s revision %i', (surveyId, version) => {
  const definition = SURVEY_DEFINITIONS.find(
    (item) => item.id === surveyId && item.version === version,
  );
  expect(definition).toBeDefined();
  expect(validateSurveyDefinition(definition).ok).toBe(true);
});

it('asks readers concerned about price to describe their current checkout barrier', () => {
  const answers = { B02: pick('complete'), B04: pick('price_barrier') };
  const barrier = getVisibleQuestions(
    assertValidSurveyDefinition(freeCreatorNoPurchaseV4),
    answers,
  ).find((q) => q.id === 'B04A');
  expect(barrier).toMatchObject({
    options: expect.arrayContaining([expect.objectContaining({ id: 'amount_due' })]),
  });
});

it('asks about balance and amount payable only after a current checkout', () => {
  const definition = assertValidSurveyDefinition(payingCreatorV6);
  const past = getVisibleQuestions(definition, { C00: pick('past') });
  const current = getVisibleQuestions(definition, { C00: pick('current') });
  expect(past.map((q) => q.id)).not.toContain('C03');
  expect(current.find((q) => q.id === 'C03')).toMatchObject({
    options: expect.arrayContaining(
      ['balance_applied', 'amount_payable'].map((id) => expect.objectContaining({ id })),
    ),
  });
});
