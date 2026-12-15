import { PgDialect } from 'drizzle-orm/pg-core';
import { beginSignupHandoff, consumeSignupHandoff } from './signup-handoff';
import { signUpOutboxEntry } from './signup';

const select = jest.fn();
const readHandoff = jest.fn();
const update = jest.fn();
const writeHandoff = jest.fn();
const upsert = jest.fn();
const mockAvailable = jest.fn();
const reference = '00000000-0000-4000-8000-000000000001';
const consent = { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' };
const now = new Date();
const clickedAt = new Date(now.getTime() - 3_000);
const createdAt = new Date(now.getTime() - 1_000);
const choiceAt = new Date(now.getTime() - 6_000);
const sessionId = Math.floor(choiceAt.getTime() / 1000);

jest.mock('@/db', () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: () => select() }) }) }),
    insert: () => ({
      values: (value: unknown) => {
        writeHandoff(value);
        return { returning: async () => [{ reference }] };
      },
    }),
    transaction: (callback: (tx: unknown) => unknown) =>
      callback({
        select: () => ({ from: () => ({ where: () => ({ for: () => readHandoff() }) }) }),
        update: () => ({
          set: (value: unknown) => {
            update(value);
            return { where: () => ({ returning: async () => [{ id: reference }] }) };
          },
        }),
        insert: () => ({
          values: (value: unknown) => {
            upsert(value);
            return {
              onConflictDoUpdate: (configuration: unknown) => {
                mockAvailable(configuration);
                return { returning: async () => [{ id: reference }] };
              },
            };
          },
        }),
      }),
  },
}));

const click = {
  attributionId: reference,
  consentVersion: 3,
  consentChoiceAt: choiceAt,
  occurredAt: clickedAt,
};
const account = {
  reference,
  secret: 'b'.repeat(43),
  clerkUserId: 'clerk-1',
  authorId: 'author-1',
  occurredAt: createdAt,
  now,
};
const evidence = {
  handoffId: reference,
  attributionId: reference,
  clientId: '123.456',
  sessionId,
  consent,
  consentChoiceAt: choiceAt,
  occurredAt: clickedAt,
  landingPath: '/en-US/campaign/sports-teams',
  campaign: { campaign_source: 'chatgpt', campaign_medium: 'cpc', campaign_name: 'sports_teams' },
};

beforeEach(() => {
  jest.clearAllMocks();
  readHandoff.mockResolvedValue([evidence]);
  select.mockResolvedValue([
    {
      ...evidence,
      consentVersion: 3,
      firstLandingPath: evidence.landingPath,
      utmSource: 'chatgpt',
      utmMedium: 'cpc',
      utmCampaign: 'sports_teams',
    },
  ]);
});

it('freezes the pre-auth receipt, campaign and consent without storing the binding secret', async () => {
  const handoff = await beginSignupHandoff(click);
  expect(handoff?.reference).toBe(reference);
  expect(handoff?.secret).toMatch(/^[a-zA-Z0-9_-]{43}$/);
  expect(writeHandoff).toHaveBeenCalledWith(
    expect.objectContaining({
      ...click,
      clientId: evidence.clientId,
      sessionId,
      bindingHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      landingPath: evidence.landingPath,
      campaign: evidence.campaign,
    }),
  );
  expect(JSON.stringify(writeHandoff.mock.calls)).not.toContain(handoff?.secret);
});

it('does not save a handoff for a different consent receipt or a missing original session', async () => {
  expect(await beginSignupHandoff({ ...click, consentChoiceAt: clickedAt })).toBeUndefined();
  select.mockResolvedValueOnce([{ ...evidence, consentVersion: 3, sessionId: null }]);
  expect(await beginSignupHandoff(click)).toBeUndefined();
  expect(writeHandoff).not.toHaveBeenCalled();
});

it('binds original identity and campaign to the durable signup key only once', async () => {
  expect(await consumeSignupHandoff(account)).toBe('linked');
  expect(upsert).toHaveBeenCalledWith(
    expect.objectContaining({
      dedupeKey: signUpOutboxEntry(account.clerkUserId, createdAt).dedupeKey,
      clientId: evidence.clientId,
      sessionId,
      occurredAt: createdAt,
      params: expect.objectContaining({ ...evidence.campaign, landing_path: evidence.landingPath }),
    }),
  );
  const query = new PgDialect().sqlToQuery(mockAvailable.mock.calls[0][0].setWhere);
  expect(query.sql).toContain('"attribution_id" is null');
  expect(query.sql).toContain('"skipped_at" is null');
  expect(update).toHaveBeenLastCalledWith({ authorId: account.authorId, consumedAt: now });
  readHandoff.mockResolvedValue([{ ...evidence, consumedAt: now, authorId: 'author-1' }]);
  expect(await consumeSignupHandoff(account)).toBe('linked');
  expect(await consumeSignupHandoff({ ...account, authorId: 'other' })).toBe(
    'signup_handoff_invalid',
  );
  expect(upsert).toHaveBeenCalledTimes(1);
});

it('does not repair a registration created before the original intent', async () => {
  expect(await consumeSignupHandoff({ ...account, occurredAt: choiceAt })).toBe(
    'signup_handoff_invalid',
  );
  expect(upsert).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});
