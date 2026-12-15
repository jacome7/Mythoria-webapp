/** @jest-environment node */

const selectMock = jest.fn();
const updateMock = jest.fn();
const transactionMock = jest.fn();
const publishStoryRequestMock = jest.fn();
const validateEventMock = jest.fn();
const sendEventMock = jest.fn();
const fanOutAdConversionsMock = jest.fn();
const deliverAdConversionsMock = jest.fn();
const scrubPaymentOrderAdContextMock = jest.fn();
const receiptMock = jest.fn();
const productionStartMock = jest.fn();

jest.mock('@/db', () => ({
  db: {
    select: (...args: unknown[]) => selectMock(...args),
    update: (...args: unknown[]) => updateMock(...args),
    transaction: (...args: unknown[]) => transactionMock(...args),
  },
}));

jest.mock('@/lib/pubsub', () => ({
  publishStoryRequest: (...args: unknown[]) => publishStoryRequestMock(...args),
}));

jest.mock('./destinations', () => ({
  ...jest.requireActual('./destinations'),
  getServerAnalyticsDestination: () => ({ measurementId: 'G-TEST123', apiSecret: 'test' }),
  getProductionAnalyticsStart: () => productionStartMock(),
}));

jest.mock('./ga4', () => ({
  ga4Service: {
    validateEvent: (...args: unknown[]) => validateEventMock(...args),
    sendEvent: (...args: unknown[]) => sendEventMock(...args),
  },
}));

jest.mock('@/lib/openai-ads/outbox', () => ({
  fanOutAdConversions: () => fanOutAdConversionsMock(),
  deliverAdConversions: () => deliverAdConversionsMock(),
  scrubPaymentOrderAdContext: () => scrubPaymentOrderAdContextMock(),
  safeAdErrorMessage: () => 'query failed',
}));

import {
  compensateGeneration,
  deliverAnalytics,
  drainDurableOutboxes,
  publishGenerations,
} from './outbox';
import { authorCreditBalances, creditLedger, paymentReviews } from '@/db/schema';

function selectionFor(rows: unknown[]) {
  const limit = jest.fn().mockResolvedValue(rows);
  return {
    from: jest.fn(() => ({
      where: jest.fn(() => ({
        limit,
        orderBy: jest.fn(() => ({ limit })),
      })),
    })),
  };
}

function mockPendingRows(rows: unknown[]) {
  selectMock.mockReturnValue(selectionFor(rows));
}

function mockUpdate(claimRows: unknown[] = []) {
  const set = jest.fn(() => ({
    where: jest.fn(() => ({ returning: jest.fn().mockResolvedValue(claimRows) })),
  }));
  updateMock.mockReturnValue({ set });
  return set;
}

function mockUpdateSequence(returningRows: unknown[][]) {
  const returning = jest.fn();
  for (const rows of returningRows) returning.mockResolvedValueOnce(rows);
  const set = jest.fn(() => ({
    where: jest.fn(() => ({ returning })),
  }));
  updateMock.mockReturnValue({ set });
  return set;
}

function compensationSelect(request: Record<string, unknown>, ledger: unknown[] = []) {
  const locked = { where: () => ({ for: async () => [request] }) };
  return jest.fn(() => ({
    from: (table: unknown) =>
      table === creditLedger
        ? { where: async () => ledger }
        : { ...locked, innerJoin: () => locked },
  }));
}

describe('durable outbox drains', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    receiptMock.mockResolvedValue([
      {
        clientId: '123.456',
        sessionId: 1712345678,
        consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
      },
    ]);
    transactionMock.mockImplementation((callback) =>
      callback({
        select: () => ({ from: () => ({ where: () => ({ for: receiptMock }) }) }),
      }),
    );
  });

  it.each(['share', 'story_share_open', 'story_share_qualified_open'])(
    'keeps the actual %s distinct from an earlier read',
    async (eventName) => {
      const params = {
        story_share_item_id: 'abcdefabcdef',
        story_share_scope: 'public',
        story_share_method: 'email',
      };
      const entry = {
        outboxId: 'second',
        dedupeKey: 'second',
        eventName,
        authorId: 'viewer',
        attributionId: 'receipt',
        clientId: '123.456',
        sessionId: 1712345678,
        engagementTimeMsec: 1,
        consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
        params,
        occurredAt: new Date(),
        attempts: 0,
      };
      mockPendingRows([entry]);
      mockUpdate([entry]);
      receiptMock.mockResolvedValue([
        {
          ...entry,
          storyShareItemId: '111111111111',
          storyShareMethod: 'copy_link',
          storyShareScope: 'private_view',
          storyShareTouchedAt: new Date(Date.now() - 10000),
          storyShareExpiresAt: new Date(Date.now() + 10000),
        },
      ]);
      validateEventMock.mockResolvedValue({ ok: true });
      sendEventMock.mockResolvedValue({ ok: true });
      await expect(deliverAnalytics()).resolves.toMatchObject({ delivered: 1 });
      expect(selectMock).toHaveBeenCalledTimes(1);
      expect(sendEventMock.mock.calls[0][0].params).toEqual(params);
      receiptMock.mockResolvedValueOnce([{ ...entry, sessionId: 456 }]);
      expect(await deliverAnalytics()).toMatchObject({ skipped: 1 });
      expect(sendEventMock).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['sign_up_started', 'login'])(
    'freezes %s and strips grant details, even across a session refresh',
    async (eventName) => {
      const grant = new Date(Date.now() - 10000);
      const entry = {
        outboxId: 'auth',
        dedupeKey: eventName + ':opaque',
        eventName,
        attributionId: 'receipt-1',
        clientId: '123.456',
        sessionId: 123,
        engagementTimeMsec: 1,
        consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
        params: { method: 'unknown', consent_version: 3, consent_choice_at: grant.toISOString() },
        occurredAt: new Date(),
        attempts: 0,
      };
      mockPendingRows([entry]);
      mockUpdate([entry]);
      const receipt = {
        clientId: entry.clientId,
        sessionId: 456,
        consent: entry.consent,
        consentVersion: 3,
        consentChoiceAt: grant,
      };
      receiptMock.mockResolvedValue([receipt]);
      validateEventMock.mockResolvedValue({ ok: true });
      sendEventMock.mockResolvedValue({ ok: true });
      await expect(deliverAnalytics()).resolves.toMatchObject({ delivered: 1 });
      expect(sendEventMock.mock.calls[0][0].params).toEqual({ method: 'unknown' });
      receiptMock
        .mockResolvedValueOnce([receipt])
        .mockResolvedValueOnce([{ ...receipt, consentChoiceAt: new Date() }]);
      await expect(deliverAnalytics()).resolves.toMatchObject({ skipped: 1 });
      expect(sendEventMock).toHaveBeenCalledTimes(1);
    },
  );

  it('does not claim pre-cutoff rows or drain without a production cutoff', async () => {
    const previousTarget = process.env.ANALYTICS_DELIVERY_TARGET;
    process.env.ANALYTICS_DELIVERY_TARGET = 'production';
    try {
      productionStartMock.mockReturnValueOnce(undefined);
      await expect(deliverAnalytics()).resolves.toMatchObject({ delivered: 0 });
      expect(selectMock).not.toHaveBeenCalled();
      productionStartMock.mockReturnValue(new Date('2026-12-01T00:00:00.000Z'));
      mockPendingRows([{ occurredAt: new Date('2026-11-30T23:59:59.999Z') }]);
      await expect(deliverAnalytics()).resolves.toMatchObject({ delivered: 0 });
      expect(updateMock).not.toHaveBeenCalled();
      expect(sendEventMock).not.toHaveBeenCalled();
    } finally {
      if (previousTarget === undefined) delete process.env.ANALYTICS_DELIVERY_TARGET;
      else process.env.ANALYTICS_DELIVERY_TARGET = previousTarget;
      productionStartMock.mockReset();
    }
  });

  it('releases the claim if the production gate closes after validation', async () => {
    const previousTarget = process.env.ANALYTICS_DELIVERY_TARGET;
    process.env.ANALYTICS_DELIVERY_TARGET = 'production';
    try {
      const start = new Date(Date.now() - 60_000);
      productionStartMock
        .mockReturnValueOnce(start)
        .mockReturnValueOnce(start)
        .mockReturnValueOnce(undefined);
      const entry = {
        outboxId: 'entry',
        dedupeKey: 'share:gate',
        eventName: 'share',
        attributionId: 'receipt-1',
        clientId: '123.456',
        sessionId: 1712345678,
        engagementTimeMsec: 100,
        consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
        params: {},
        occurredAt: new Date(),
        attempts: 0,
      };
      mockPendingRows([entry]);
      const set = mockUpdate([entry]);
      validateEventMock.mockResolvedValue({ ok: true, errors: [] });
      await expect(deliverAnalytics()).resolves.toMatchObject({ delivered: 0, deferred: 1 });
      expect(sendEventMock).not.toHaveBeenCalled();
      expect(set).toHaveBeenCalledWith(
        expect.objectContaining({ claimToken: null, claimedAt: null }),
      );
    } finally {
      if (previousTarget === undefined) delete process.env.ANALYTICS_DELIVERY_TARGET;
      else process.env.ANALYTICS_DELIVERY_TARGET = previousTarget;
      productionStartMock.mockReset();
    }
  });

  it.each([false, true])('withholds orphan refunds (purchase skipped %s)', async (terminal) => {
    const entry = {
      outboxId: 'refund',
      dedupeKey: 'refund:fixture',
      eventName: 'refund',
      params: { transaction_id: 'order' },
      authorId: 'a',
      occurredAt: new Date(),
      consent: { analyticsStorage: 'granted' },
    };
    selectMock
      .mockReturnValueOnce(selectionFor([entry]))
      .mockReturnValueOnce(selectionFor(terminal ? [{ skippedAt: new Date() }] : []));
    mockUpdate([entry]);
    await expect(deliverAnalytics()).resolves.toMatchObject({
      skipped: terminal ? 1 : 0,
      deferred: terminal ? 0 : 1,
    });
    expect(sendEventMock).not.toHaveBeenCalled();
  });
  it('validates analytics before delivery and retries a rejected payload', async () => {
    const entry = {
      outboxId: 'outbox-1',
      dedupeKey: 'purchase:order-1',
      eventName: 'purchase',
      authorId: 'author-1',
      attributionId: 'receipt-1',
      clientId: '123.456',
      userId: null,
      sessionId: 123,
      engagementTimeMsec: 100,
      consent: {
        analyticsStorage: 'granted',
        adUserData: 'denied',
        adPersonalization: 'denied',
      },
      params: { transaction_id: 'order-1', value: 10, currency: 'EUR', items: [] },
      occurredAt: new Date('2026-07-17T00:00:00Z'),
      attempts: 0,
    };
    mockPendingRows([entry]);
    const set = mockUpdate([entry]);
    receiptMock.mockResolvedValue([
      { clientId: entry.clientId, sessionId: entry.sessionId, consent: entry.consent },
    ]);
    validateEventMock.mockResolvedValue({ ok: false, errors: ['invalid value'] });

    await expect(deliverAnalytics()).resolves.toEqual({
      delivered: 0,
      failed: 1,
      skipped: 0,
      deferred: 0,
    });
    expect(validateEventMock).toHaveBeenCalledTimes(1);
    expect(sendEventMock).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ attempts: 1, lastError: 'invalid value' }),
    );
  });

  it('withholds collection when the receipt is revoked after validation', async () => {
    const entry = {
      outboxId: 'outbox-1',
      dedupeKey: 'share:synthetic',
      eventName: 'share',
      attributionId: 'receipt-1',
      clientId: '123.456',
      sessionId: 123,
      engagementTimeMsec: 100,
      consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
      params: {},
      occurredAt: new Date(),
      attempts: 0,
    };
    mockPendingRows([entry]);
    const set = mockUpdate([entry]);
    validateEventMock.mockResolvedValue({ ok: true, errors: [] });
    receiptMock.mockResolvedValueOnce([
      { clientId: entry.clientId, sessionId: entry.sessionId, consent: entry.consent },
    ]);
    receiptMock.mockResolvedValueOnce([]);

    await expect(deliverAnalytics()).resolves.toMatchObject({ delivered: 0, skipped: 1 });
    expect(validateEventMock).toHaveBeenCalledTimes(1);
    expect(sendEventMock).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ suppressionReason: 'receipt_unavailable' }),
    );
  });

  it('does not deliver analytics when another worker owns the atomic claim', async () => {
    mockPendingRows([
      {
        outboxId: 'outbox-1',
        dedupeKey: 'purchase:order-1',
        eventName: 'purchase',
        occurredAt: new Date('2026-07-17T00:00:00Z'),
        attempts: 0,
      },
    ]);
    mockUpdate([]);

    await expect(deliverAnalytics()).resolves.toEqual({
      delivered: 0,
      failed: 0,
      skipped: 0,
      deferred: 0,
    });
    expect(validateEventMock).not.toHaveBeenCalled();
    expect(sendEventMock).not.toHaveBeenCalled();
  });

  it('never fills missing purchase evidence from a later receipt', async () => {
    const pending = {
      outboxId: 'outbox-1',
      dedupeKey: 'purchase:order-1',
      eventName: 'purchase',
      authorId: 'author-1',
      attributionId: 'receipt-1',
      clientId: null,
      userId: 'clerk-1',
      sessionId: null,
      consent: {
        analyticsStorage: 'granted',
        adUserData: 'denied',
        adPersonalization: 'denied',
      },
      params: { transaction_id: 'order-1', value: 5, currency: 'EUR', items: [] },
      occurredAt: new Date(),
      attempts: 0,
    };
    mockPendingRows([pending]);
    mockUpdate([pending]);
    await expect(deliverAnalytics()).resolves.toMatchObject({ skipped: 1, delivered: 0 });
    expect(selectMock).toHaveBeenCalledTimes(1);
    expect(sendEventMock).not.toHaveBeenCalled();
  });

  it('does not infer an attribution from another session for an unlinked event', async () => {
    const pending = {
      outboxId: 'unlinked',
      dedupeKey: 'purchase:unlinked',
      eventName: 'purchase',
      authorId: 'author-1',
      clientId: null,
      sessionId: null,
      engagementTimeMsec: null,
      consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
      params: {},
      occurredAt: new Date(),
      attempts: 0,
    };
    mockPendingRows([pending]);
    mockUpdate([pending]);
    await expect(deliverAnalytics()).resolves.toMatchObject({ delivered: 0, skipped: 1 });
    expect(selectMock).toHaveBeenCalledTimes(1);
    expect(sendEventMock).not.toHaveBeenCalled();
  });

  it.each([
    ['client', '999.888', 123],
    ['session', '123.456', 456],
  ])(
    'does not replace the event identity after the receipt %s changes',
    async (_, clientId, sessionId) => {
      const pending = {
        outboxId: 'mismatch',
        dedupeKey: 'story_generation_completed:mismatch',
        eventName: 'story_generation_completed',
        authorId: 'author-1',
        attributionId: 'receipt-1',
        clientId: '123.456',
        sessionId: 123,
        engagementTimeMsec: 100,
        consent: { analyticsStorage: 'granted', adUserData: 'denied', adPersonalization: 'denied' },
        params: {},
        occurredAt: new Date(),
        attempts: 0,
      };
      selectMock
        .mockReturnValueOnce(selectionFor([pending]))
        .mockReturnValueOnce(selectionFor([{ attributionId: 'receipt-1', clientId, sessionId }]));
      const set = mockUpdate([pending]);
      await expect(deliverAnalytics()).resolves.toMatchObject({ delivered: 0, skipped: 1 });
      expect(set).toHaveBeenCalledWith(
        expect.objectContaining({
          suppressionReason: 'receipt_unavailable',
          lastError: 'Recorded analytics identity does not match the linked receipt',
        }),
      );
      expect(validateEventMock).not.toHaveBeenCalled();
      expect(sendEventMock).not.toHaveBeenCalled();
    },
  );

  it('defers a recent consented event without consuming a GA delivery attempt', async () => {
    const pending = {
      outboxId: 'outbox-1',
      dedupeKey: 'story_generation_completed:run-1',
      eventName: 'story_generation_completed',
      authorId: 'author-1',
      clientId: null,
      userId: 'clerk-1',
      sessionId: null,
      consent: {
        analyticsStorage: 'granted',
        adUserData: 'denied',
        adPersonalization: 'denied',
      },
      params: { story_id: 'story-1' },
      occurredAt: new Date(),
      attempts: 0,
    };
    selectMock.mockReturnValueOnce(selectionFor([pending]));
    const set = mockUpdateSequence([[pending]]);

    await expect(deliverAnalytics()).resolves.toEqual({
      delivered: 0,
      failed: 0,
      skipped: 0,
      deferred: 1,
    });
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        claimToken: null,
        claimedAt: null,
        lastError: 'Awaiting explicit session-linked analytics context',
      }),
    );
    expect(set).not.toHaveBeenCalledWith(expect.objectContaining({ attempts: 1 }));
    expect(validateEventMock).not.toHaveBeenCalled();
  });

  it('publishes only the stable story and run contract', async () => {
    mockPendingRows([
      {
        runId: 'run-1',
        storyId: 'story-1',
        publishAttempts: 0,
        createdAt: new Date('2026-07-17T00:00:00Z'),
      },
    ]);
    mockUpdate([
      {
        runId: 'run-1',
        storyId: 'story-1',
        publishAttempts: 0,
        createdAt: new Date('2026-07-17T00:00:00Z'),
      },
    ]);
    publishStoryRequestMock.mockResolvedValue('message-1');

    await expect(publishGenerations()).resolves.toEqual({ published: 1, failed: 0 });
    expect(publishStoryRequestMock).toHaveBeenCalledWith({ storyId: 'story-1', runId: 'run-1' });
  });

  it('leaves the claim recoverable when Pub/Sub accepts but its acknowledgement cannot be saved', async () => {
    const request = { runId: 'run-1', storyId: 'story-1', publishAttempts: 7 };
    mockPendingRows([request]);
    updateMock
      .mockReturnValueOnce({ set: () => ({ where: () => ({ returning: async () => [request] }) }) })
      .mockReturnValueOnce({
        set: () => ({
          where: async () => {
            throw new Error('database unavailable');
          },
        }),
      });
    publishStoryRequestMock.mockResolvedValue('acknowledged');
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(publishGenerations()).resolves.toEqual({ published: 0, failed: 1 });
      expect(transactionMock).not.toHaveBeenCalled();
      expect(updateMock).toHaveBeenCalledTimes(2);
    } finally {
      logged.mockRestore();
    }
  });

  it('records idempotent review evidence after permanent legacy delivery failure', async () => {
    mockPendingRows([
      {
        runId: 'run-1',
        storyId: 'story-1',
        publishAttempts: 7,
        createdAt: new Date('2026-07-17T00:00:00Z'),
      },
    ]);
    mockUpdate([
      {
        runId: 'run-1',
        storyId: 'story-1',
        publishAttempts: 7,
        createdAt: new Date('2026-07-17T00:00:00Z'),
      },
    ]);
    publishStoryRequestMock.mockRejectedValue(new Error('Pub/Sub unavailable'));
    const onConflictDoNothing = jest.fn();
    const insertValues = jest.fn(() => ({ onConflictDoNothing }));
    const set = jest.fn(() => ({
      where: () => ({ returning: async () => [{ storyId: 'story-1' }] }),
    }));
    const tx = {
      select: compensationSelect(
        {
          runId: 'run-1',
          authorId: 'author-1',
          storyId: 'story-1',
          creditsSpent: 3,
        },
        [{ key: 'story_generation:run-1:eBookGeneration', amount: -3, type: 'eBookGeneration' }],
      ),
      insert: jest.fn(() => ({ values: insertValues })),
      update: jest.fn(() => ({ set })),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    await expect(publishGenerations()).resolves.toEqual({ published: 0, failed: 1 });
    await expect(publishGenerations()).resolves.toEqual({ published: 0, failed: 1 });

    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: 'author-1',
        key: 'story_generation:run-1',
        reason: 'unresolved_legacy_debit',
      }),
    );
    expect(insertValues).toHaveBeenCalledTimes(2);
    expect(onConflictDoNothing).toHaveBeenCalledTimes(2);
    expect(tx.insert).toHaveBeenCalledWith(paymentReviews);
    expect(tx.insert).not.toHaveBeenCalledWith(creditLedger);
    expect(tx.update).not.toHaveBeenCalledWith(authorCreditBalances);
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'delivery_failed',
        terminalAt: expect.any(Date),
        compensatedAt: null,
      }),
    );
  });

  it('does not publish when another drain already owns the atomic claim', async () => {
    mockPendingRows([{ runId: 'run-1', storyId: 'story-1', publishAttempts: 0 }]);
    mockUpdate([]);

    await expect(publishGenerations()).resolves.toEqual({ published: 0, failed: 0 });
    expect(publishStoryRequestMock).not.toHaveBeenCalled();
  });

  it('preserves a published story when a zero-credit Admin restart cannot be delivered', async () => {
    const set = jest.fn((_values: Record<string, unknown>) => ({
      where: jest.fn().mockResolvedValue(undefined),
    }));
    const tx = {
      select: compensationSelect({
        runId: 'admin-run-1',
        authorId: 'author-1',
        storyId: 'story-1',
        creditsSpent: 0,
      }),
      insert: jest.fn(),
      update: jest.fn(() => ({ set })),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    await compensateGeneration('admin-run-1');

    expect(tx.insert).not.toHaveBeenCalled();
    expect(set).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ storyGenerationStatus: 'failed' }),
    );
    expect(set.mock.calls[0]?.[0]).not.toHaveProperty('status');
    expect(set).toHaveBeenNthCalledWith(2, expect.objectContaining({ status: 'delivery_failed' }));
  });
});

describe('OpenAI Ads drain', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPendingRows([]);
    fanOutAdConversionsMock.mockResolvedValue({ created: 0 });
    deliverAdConversionsMock.mockResolvedValue({
      delivered: 1,
      failed: 0,
      skipped: 0,
      deferred: 0,
    });
  });

  it('scrubs the payment-order ad context after delivering conversions', async () => {
    scrubPaymentOrderAdContextMock.mockResolvedValue({ scrubbed: 2 });

    const result = await drainDurableOutboxes();

    expect(result.ads).toEqual({
      fanOut: { created: 0 },
      delivery: { delivered: 1, failed: 0, skipped: 0, deferred: 0 },
      paymentScrub: { scrubbed: 2 },
    });
    expect(deliverAdConversionsMock.mock.invocationCallOrder[0]).toBeLessThan(
      scrubPaymentOrderAdContextMock.mock.invocationCallOrder[0],
    );
  });

  it('isolates a failed scrub from the rest of the drain', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    scrubPaymentOrderAdContextMock.mockRejectedValue(new Error('boom'));

    const result = await drainDurableOutboxes();

    expect(result.ads.paymentScrub).toEqual({ error: 'payment_scrub_failed' });
    expect(result.ads.delivery).toEqual({ delivered: 1, failed: 0, skipped: 0, deferred: 0 });
    expect(result.analytics).toEqual({ delivered: 0, failed: 0, skipped: 0, deferred: 0 });
    expect(result.generation).toEqual({ published: 0, failed: 0 });
  });
});
