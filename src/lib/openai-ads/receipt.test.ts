/** @jest-environment node */
import { sendWithReceipts, sourceKey } from './receipt';
import { sendOpenAiEvents } from './capi';
import { conversions } from './events';
import { PgDialect } from 'drizzle-orm/pg-core';
const mockQuery = jest.fn();
jest.mock('@/db', () => ({
  db: { transaction: (fn: (tx: unknown) => unknown) => fn({ execute: mockQuery }) },
}));
jest.mock('./capi', () => ({
  adStart: () => new Date(1000),
  sendOpenAiEvents: jest.fn().mockResolvedValue({ ok: true }),
}));
const item = {
  entry: { authorId: 'a', outboxId: 'x', createdAt: new Date(2000), occurredAt: new Date(2000) },
  event: {
    type: 'order_created',
    id: 'order_secret',
    source_url: 'https://mythoria.pt/private',
    user: { external_ids_sha256: ['a'.repeat(64)], ip_address: '192.0.2.1' },
    oppref: 'different',
  },
} as unknown as Parameters<typeof sendWithReceipts>[0][number];
beforeEach(() => {
  jest.clearAllMocks();
});
it('fails closed without an exact live receipt', async () => {
  mockQuery.mockResolvedValue({ rows: [] });
  expect((await sendWithReceipts([item])).blocked.has('x')).toBe(true);
  const q = new PgDialect().sqlToQuery(mockQuery.mock.calls[0][0]);
  expect(q.params).toContain('secret');
  for (const clause of [
    'r.revoked_at IS NULL',
    'r.expires_at>clock_timestamp()',
    'r.consent_version::text=s.version',
    'r.advertising_revoked_at IS NULL',
    'FOR SHARE OF r',
    "r.consent->>'adUserData'='granted'",
  ])
    expect(q.sql).toContain(clause);
  expect(sendOpenAiEvents).not.toHaveBeenCalled();
});
it('excludes earlier events even with current consent', async () => {
  await sendWithReceipts([{ ...item, entry: { ...item.entry, occurredAt: new Date(999) } }]);
  expect(mockQuery).not.toHaveBeenCalled();
  expect(sendOpenAiEvents).not.toHaveBeenCalled();
});
it('minimizes identifiers even on a match', async () => {
  mockQuery.mockResolvedValue({ rows: [{ oppref: null }] });
  await sendWithReceipts([item]);
  const sent = jest.mocked(sendOpenAiEvents).mock.calls[0][0][0];
  expect(sent.id).toMatch(/^[a-f0-9]{64}$/);
  expect(sent.user).toEqual({ external_ids_sha256: ['a'.repeat(64)] });
  expect(sent.source_url).toBe('https://mythoria.pt/');
  expect(sent.oppref).toBeUndefined();
});
it('only maps registered events and checkout', () => {
  const key = (c: ReturnType<typeof conversions.storyGenerated>) =>
    sourceKey({
      ...item.event,
      type: c.eventType,
      id: c.eventId,
      custom_event_name: c.customEventName,
    });
  expect(key(conversions.storyGenerated('run'))).toBe('story_generation_completed:run');
  expect(key(conversions.storyLead('run'))).toBe('story:run:requested');
  expect(key(conversions.registrationCompleted('user'))).toMatch(/^sign_up:sha256:[a-f0-9]{64}$/);
  expect(key(conversions.storyShared('share'))).toBeUndefined();
  expect(sourceKey({ ...item.event, type: 'checkout_started', id: 'checkout_abc' })).toBe('abc');
});

it('requires a consumed handoff with the original session and grant for registration', async () => {
  mockQuery.mockResolvedValue({ rows: [] });
  const event = { ...item.event, type: 'registration_completed' as const, id: 'signup_test' };
  await sendWithReceipts([{ ...item, event }]);
  const { sql } = new PgDialect().sqlToQuery(mockQuery.mock.calls[0][0]);
  for (const clause of [
    'analytics_signup_handoffs h',
    'h.consumed_at IS NOT NULL',
    'h.client_id=s.cid',
    'h.session_id::text=s.sid',
    'h.consent_choice_at=r.consent_choice_at',
    'h.consent_version=r.consent_version',
    "h.consent->>'adUserData'='granted'",
  ])
    expect(sql).toContain(clause);
  expect(sendOpenAiEvents).not.toHaveBeenCalled();
});
