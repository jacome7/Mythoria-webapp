/** @jest-environment node */
import { createHash } from 'node:crypto';

const transactionMock = jest.fn();
const enqueueAdConversionMock = jest.fn();
const consumeDirectOrderMock = jest.fn();
const restoreDirectOrderByActionMock = jest.fn();

jest.mock('@/lib/direct-payments', () => ({
  ...jest.requireActual('@/lib/direct-payments'),
  consumeDirectOrder: (...args: unknown[]) => consumeDirectOrderMock(...args),
  restoreDirectOrderByAction: (...args: unknown[]) => restoreDirectOrderByActionMock(...args),
}));

jest.mock('@/lib/openai-ads/outbox', () => ({
  enqueueAdConversion: (...args: unknown[]) => enqueueAdConversionMock(...args),
}));

jest.mock('@/db', () => ({
  db: { transaction: (...args: unknown[]) => transactionMock(...args) },
}));

import {
  compensateProductGeneration,
  markProductGenerationQueued,
  printOrderRequestedOutboxEntry,
  startProductGeneration,
  SurveyRewardFundingError,
} from './product-generation';

const consent = {
  analyticsStorage: 'granted' as const,
  adUserData: 'denied' as const,
  adPersonalization: 'denied' as const,
};

const input = {
  directOrderId: 'order-1',
  actionType: 'audiobook_generation' as const,
  authorId: 'author-1',
  userId: 'clerk-1',
  storyId: 'story-1',
  idempotencyKey: 'request-1',
  creditsSpent: 5,
  creditEventType: 'audioBookGeneration' as const,
  analyticsConsent: consent,
};

describe('product generation requests', () => {
  beforeEach(() => jest.clearAllMocks());

  it('consumes the paid order and saves the durable request in one locked transaction', async () => {
    const selectRows = [[], [], [{ totalCredits: 10 }]];
    const insertedRequest = {
      runId: 'run-1',
      status: 'pending',
      ...input,
      consent,
      clientId: null,
      sessionId: null,
      attributionId: null,
      primaryIntent: null,
      landingSlug: null,
      pageLocation: null,
      pageReferrer: null,
      engagementTimeMsec: null,
    };
    const insertValues = jest.fn((values: Record<string, unknown>) => ({
      returning: jest.fn().mockResolvedValue('actionType' in values ? [insertedRequest] : []),
    }));
    const tx = {
      execute: jest.fn().mockResolvedValue(undefined),
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: () => {
            const result = selectRows.shift() ?? [];
            return Object.assign(Promise.resolve(result), {
              orderBy: () => ({ limit: async () => result }),
            });
          },
        })),
      })),
      insert: jest.fn(() => ({ values: insertValues })),
      update: jest.fn(() => ({
        set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      })),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    await expect(startProductGeneration(input)).resolves.toMatchObject({
      request: { runId: 'run-1' },
      remainingCredits: 0,
      duplicate: false,
    });
    expect(tx.execute).toHaveBeenCalledTimes(1);
    expect(consumeDirectOrderMock).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: input.directOrderId, product: 'audiobook' }),
      tx,
    );
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'audiobook_generation',
        idempotencyKey: expect.stringMatching(/^direct:order-1:/),
        creditsSpent: 0,
      }),
    );
  });

  it('rejects self-print funding for a reading proof after resolving existing purchases', async () => {
    const selectRows = [[], [], [{ totalCredits: 10 }]];
    const tx = {
      execute: jest.fn(),
      select: () => ({
        from: () => ({
          where: () => {
            const result = selectRows.shift() ?? [];
            return Object.assign(Promise.resolve(result), {
              orderBy: () => ({ limit: async () => result }),
            });
          },
        }),
      }),
      insert: jest.fn(),
      update: jest.fn(),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));
    await expect(
      startProductGeneration({
        ...input,
        actionType: 'self_print',
        creditEventType: 'selfPrinting',
        premiumSelfPrint: {
          generateCMYK: false,
          premiumBook: {
            state: 'published',
            type: 'premium_children',
            version: 1,
            revision: 'proof',
            readingProof: true,
            manifest: { key: 'unused', generation: '1', sha256: 'a'.repeat(64), bytes: 1 },
          },
        },
      }),
    ).rejects.toThrow('unavailable for paid printing');
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('uses a fresh run for a restored order and retains the author credit balance', async () => {
    const failed = { ...input, runId: 'old-run', status: 'failed' };
    const directOrderId = 'ad915b13-e8fd-4a51-b7ac-5e1e98db6c76';
    const selectRows = [[failed], [], [{ totalCredits: 1 }]];
    const insertValues = jest.fn((values: Record<string, unknown>) => ({
      returning: jest.fn().mockResolvedValue([{ ...values, status: 'pending' }]),
    }));
    const tx = {
      execute: jest.fn(),
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => {
            const result = selectRows.shift();
            return Object.assign(Promise.resolve(result), {
              orderBy: () => ({ limit: async () => result }),
            });
          }),
        })),
      })),
      insert: jest.fn(() => ({ values: insertValues })),
      update: jest.fn(),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    const started = await startProductGeneration({ ...input, directOrderId });

    expect(consumeDirectOrderMock).toHaveBeenCalledWith(
      {
        authorId: input.authorId,
        orderId: directOrderId,
        targetId: input.storyId,
        product: 'audiobook',
        actionId: started.request.runId,
      },
      tx,
    );
    expect(started.request.runId).not.toBe(failed.runId);
    expect(started).toMatchObject({
      duplicate: false,
      remainingCredits: 0,
      request: { creditsSpent: 0, fundingSource: 'direct_payment' },
    });
    expect(tx.insert).toHaveBeenCalledTimes(1);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('only resumes a pending direct request with the same order and launch options', async () => {
    const directOrderId = 'c5b2c9ce-5c0e-4544-9387-9070446809bd';
    const directOptions = { voice: 'Sulafat', includeBackgroundMusic: false };
    const fingerprint = createHash('sha256').update(JSON.stringify(directOptions)).digest('hex');
    const pending = {
      ...input,
      runId: 'pending-run',
      status: 'pending',
      fundingSource: 'direct_payment',
      idempotencyKey: `direct:${directOrderId}:pending-run:${fingerprint}`,
    };
    const selectRows = [[], [pending], [pending], [pending], [{ totalCredits: 1 }]];
    const tx = {
      execute: jest.fn(),
      select: () => ({
        from: () => ({
          where: () => {
            const result = selectRows.shift();
            return Object.assign(Promise.resolve(result), {
              orderBy: () => ({ limit: async () => result }),
            });
          },
        }),
      }),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    await expect(
      startProductGeneration({
        ...input,
        directOrderId: 'ad915b13-e8fd-4a51-b7ac-5e1e98db6c76',
        directOptions,
      }),
    ).rejects.toMatchObject({ code: 'product_generation_in_progress' });
    await expect(
      startProductGeneration({ ...input, directOrderId, directOptions: { voice: 'Other' } }),
    ).rejects.toMatchObject({ code: 'product_launch_options_changed' });
    expect(consumeDirectOrderMock).not.toHaveBeenCalled();

    await expect(
      startProductGeneration({ ...input, directOrderId, directOptions }),
    ).resolves.toMatchObject({ duplicate: true, request: pending });
    expect(consumeDirectOrderMock).toHaveBeenCalledWith(
      expect.objectContaining({ actionId: pending.runId, orderId: directOrderId }),
      tx,
    );
  });

  it('restores a direct order after a confirmed queue rejection', async () => {
    const run = {
      ...input,
      runId: 'direct-run',
      status: 'pending',
      creditsSpent: 0,
      fundingSource: 'direct_payment',
      consent: null,
    };
    const tx = {
      select: () => ({ from: () => ({ where: () => ({ for: async () => [run] }) }) }),
      update: jest.fn(() => ({ set: () => ({ where: async () => undefined }) })),
      insert: jest.fn(),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));
    await expect(compensateProductGeneration(run.runId, 'queue', 'rejected')).resolves.toBe(true);
    expect(restoreDirectOrderByActionMock).toHaveBeenCalledWith(
      { authorId: input.authorId, actionId: run.runId, product: 'audiobook' },
      tx,
    );
    expect(tx.insert).not.toHaveBeenCalled();
  });

  it('returns an existing request without a second debit', async () => {
    const existing = {
      fundingSource: 'direct_payment',
      idempotencyKey:
        'direct:order-1:run-existing:' + createHash('sha256').update('{}').digest('hex'),
      runId: 'run-existing',
      status: 'queued',
      authorId: 'author-1',
      storyId: 'story-1',
      actionType: 'audiobook_generation',
    };
    const selectRows = [[existing], [{ totalCredits: 5 }]];
    const tx = {
      execute: jest.fn().mockResolvedValue(undefined),
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: () => {
            const result = selectRows.shift() ?? [];
            return Object.assign(Promise.resolve(result), {
              orderBy: () => ({ limit: async () => result }),
            });
          },
        })),
      })),
      insert: jest.fn(),
      update: jest.fn(),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    await expect(startProductGeneration(input)).resolves.toMatchObject({
      request: { runId: 'run-existing' },
      remainingCredits: 0,
      duplicate: true,
    });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('writes the requested outbox event only after the request becomes queued', async () => {
    const pending = {
      runId: 'run-1',
      actionType: 'audiobook_generation' as const,
      storyId: 'story-1',
      authorId: 'author-1',
      userId: 'clerk-1',
      creditsSpent: 5,
      consent,
      attributionId: null,
      clientId: '123.456',
      sessionId: 123,
      primaryIntent: 'romance',
      landingSlug: '/pt-PT/lp/romance',
      pageLocation: 'https://mythoria.pt/pt-PT/lp/romance',
      pageReferrer: null,
      engagementTimeMsec: 100,
      status: 'pending' as const,
    };
    const queued = { ...pending, status: 'queued' as const };
    const insertValues = jest.fn(() => ({
      onConflictDoNothing: jest.fn().mockResolvedValue(undefined),
    }));
    const tx = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({ where: jest.fn().mockResolvedValue([pending]) })),
      })),
      update: jest.fn(() => ({
        set: jest.fn(() => ({
          where: jest.fn(() => ({ returning: jest.fn().mockResolvedValue([queued]) })),
        })),
      })),
      insert: jest.fn(() => ({ values: insertValues })),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    await expect(markProductGenerationQueued('run-1', 'message-1')).resolves.toMatchObject({
      status: 'queued',
    });
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: 'audiobook_generation_requested:run-1',
        eventName: 'audiobook_generation_requested',
        params: expect.objectContaining({
          item_id: expect.stringMatching(/^[a-f0-9]{12}$/),
          action_type: 'audiobook_generation',
          run_ref: expect.stringMatching(/^[a-f0-9]{12}$/),
        }),
      }),
    );
    expect(JSON.stringify(insertValues.mock.calls)).not.toContain('run_id');
  });

  it('stores the sanitized ad context on a direct request', async () => {
    const selectRows = [[], [], [{ totalCredits: 10 }]];
    const insertValues = jest.fn((values: Record<string, unknown>) => ({
      returning: jest
        .fn()
        .mockResolvedValue('actionType' in values ? [{ runId: 'run-1', status: 'pending' }] : []),
    }));
    const tx = {
      execute: jest.fn().mockResolvedValue(undefined),
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: () => {
            const result = selectRows.shift() ?? [];
            return Object.assign(Promise.resolve(result), {
              orderBy: () => ({ limit: async () => result }),
            });
          },
        })),
      })),
      insert: jest.fn(() => ({ values: insertValues })),
      update: jest.fn(() => ({
        set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      })),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    await startProductGeneration({
      ...input,
      adContext: {
        adConsent: 'denied',
        oppref: 'must-be-dropped',
        sourceUrl: 'https://mythoria.pt/en-US/stories/listen/:id',
        capturedAt: '2026-11-16T10:00:00.000Z',
      },
    });

    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'audiobook_generation',
        adContext: {
          adConsent: 'denied',
          sourceUrl: 'https://mythoria.pt/en-US/stories/listen/:id',
          capturedAt: '2026-11-16T10:00:00.000Z',
        },
      }),
    );
  });

  describe('OpenAI Ads conversion on queue confirmation', () => {
    const adContext = {
      adConsent: 'granted' as const,
      oppref: 'opp-1',
      sourceUrl: 'https://mythoria.pt/en-US/stories/:id',
      capturedAt: '2026-11-16T10:00:00.000Z',
    };
    const pendingRow = (overrides: Record<string, unknown>) => ({
      runId: 'run-1',
      actionType: 'self_print',
      storyId: 'story-1',
      authorId: 'author-1',
      status: 'pending',
      consent: null,
      fundingSource: 'credits',
      adContext,
      ...overrides,
    });
    function queueTx(row: Record<string, unknown>) {
      const tx = {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn().mockResolvedValue([row]) })),
        })),
        update: jest.fn(() => ({
          set: jest.fn(() => ({
            where: jest.fn(() => ({
              returning: jest.fn().mockResolvedValue([{ ...row, status: 'queued' }]),
            })),
          })),
        })),
        insert: jest.fn(() => ({
          values: jest.fn(() => ({ onConflictDoNothing: jest.fn().mockResolvedValue(undefined) })),
        })),
      };
      transactionMock.mockImplementation(async (callback) => callback(tx));
      return tx;
    }

    it.each([
      ['self_print', 'self_print_requested', 'self_print_run-1'],
      ['audiobook_generation', 'audiobook_requested', 'audiobook_run-1'],
    ])('enqueues the %s conversion in the queue transaction', async (actionType, name, eventId) => {
      const tx = queueTx(pendingRow({ actionType }));
      await markProductGenerationQueued('run-1', 'message-1');
      expect(enqueueAdConversionMock).toHaveBeenCalledWith(tx, {
        conversion: expect.objectContaining({ customEventName: name, eventId }),
        authorId: 'author-1',
        adContext,
        occurredAt: expect.any(Date),
      });
      // The raw context must not stay on the request once it has been handed to the outbox.
      const setMock = tx.update.mock.results[0].value.set as jest.Mock;
      expect(setMock).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'queued', adContext: null }),
      );
    });

    it.each([
      ['survey reward funding', { fundingSource: 'survey_reward' }],
      ['no captured ad context (MCP)', { adContext: null }],
    ])('skips the conversion for %s', async (_label, overrides) => {
      queueTx(pendingRow(overrides));
      await markProductGenerationQueued('run-1', 'message-1');
      expect(enqueueAdConversionMock).not.toHaveBeenCalled();
    });
  });

  it('does not refund an already compensated request twice', async () => {
    const tx = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({
            for: () =>
              Promise.resolve([{ runId: 'run-1', status: 'failed', compensatedAt: new Date() }]),
          })),
        })),
      })),
      insert: jest.fn(),
      update: jest.fn(),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    await expect(
      compensateProductGeneration('run-1', 'queue', 'pubsub_publish_failed'),
    ).resolves.toBe(false);
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('leaves a request that a concurrent launcher already queued untouched', async () => {
    const tx = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({
            for: () => Promise.resolve([{ runId: 'run-1', status: 'queued', compensatedAt: null }]),
          })),
        })),
      })),
      insert: jest.fn(),
      update: jest.fn(),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));

    await expect(
      compensateProductGeneration('run-1', 'queue', 'pubsub_publish_failed'),
    ).resolves.toBe(false);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('builds one consented, PII-free print order requested event', () => {
    const entry = printOrderRequestedOutboxEntry({
      printRequestId: 'print-1',
      storyId: 'story-1',
      authorId: 'author-1',
      userId: 'clerk-1',
      creditsSpent: 12,
      numberOfCopies: 2,
      occurredAt: new Date('2026-08-11T10:00:00Z'),
      analyticsContext: {
        clientId: '123.456',
        sessionId: 123,
        consent,
      },
      primaryIntent: 'romance',
    });

    expect(entry).toMatchObject({
      dedupeKey: 'print_order_requested:print-1',
      eventName: 'print_order_requested',
      params: {
        item_id: expect.stringMatching(/^[a-f0-9]{12}$/),
        action_type: 'print_order',
        print_request_ref: expect.stringMatching(/^[a-f0-9]{12}$/),
        credits_spent: 12,
        number_of_copies: 2,
        primary_intent: 'romance',
      },
    });
    expect(JSON.stringify(entry)).not.toContain('@');
  });
});

describe('survey reward funded product generation', () => {
  beforeEach(() => jest.clearAllMocks());

  const rewardInput = {
    actionType: 'audiobook_generation' as const,
    authorId: 'author-1',
    userId: 'clerk-1',
    storyId: 'story-1',
    idempotencyKey: 'survey_reward:ent-1',
    creditsSpent: 0,
    creditEventType: 'audioBookGeneration' as const,
    funding: { type: 'survey_reward' as const, entitlementId: 'ent-1' },
  };

  const entitlement = (overrides: Record<string, unknown> = {}) => ({
    entitlementId: 'ent-1',
    authorId: 'author-1',
    rewardType: 'audiobook',
    storyId: 'story-1',
    status: 'selected',
    attempts: 0,
    productRunId: null,
    expiresAt: null,
    ...overrides,
  });

  /** Each `where()` resolves to the next queued row set; `.for('update')` resolves to the same. */
  function makeTx(selectRows: unknown[][]) {
    const insertValues = jest.fn((values: Record<string, unknown>) => ({
      returning: jest.fn().mockResolvedValue([{ runId: 'run-1', status: 'pending', ...values }]),
    }));
    const updateSet = jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) }));
    const tx = {
      execute: jest.fn().mockResolvedValue(undefined),
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => {
            const rows = selectRows.shift() || [];
            return Object.assign(Promise.resolve(rows), { for: () => Promise.resolve(rows) });
          }),
        })),
      })),
      insert: jest.fn(() => ({ values: insertValues })),
      update: jest.fn(() => ({ set: updateSet })),
    };
    transactionMock.mockImplementation(async (callback) => callback(tx));
    return { tx, insertValues, updateSet };
  }

  it('creates a zero-credit request and marks the entitlement processing without ledger writes', async () => {
    const { tx, insertValues, updateSet } = makeTx([
      [entitlement()],
      [],
      [],
      [{ totalCredits: 3 }],
    ]);

    await expect(startProductGeneration(rewardInput)).resolves.toMatchObject({
      request: { runId: expect.any(String) },
      remainingCredits: 0,
      duplicate: false,
    });

    expect(tx.insert).toHaveBeenCalledTimes(1);
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        creditsSpent: 0,
        fundingSource: 'survey_reward',
        rewardEntitlementId: 'ent-1',
        idempotencyKey: 'survey_reward:ent-1:1',
      }),
    );
    expect(insertValues).not.toHaveBeenCalledWith(
      expect.objectContaining({ amount: expect.anything() }),
    );
    expect(tx.update).toHaveBeenCalledTimes(1);
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'processing',
        attempts: 1,
        productRunId: expect.any(String),
        redeemedAt: expect.any(Date),
      }),
    );
  });

  it('uses the next attempt number for the idempotency key on a retry after failure', async () => {
    const { insertValues } = makeTx([
      [entitlement({ status: 'failed', attempts: 1 })],
      [],
      [],
      [{ totalCredits: 0 }],
    ]);
    await startProductGeneration(rewardInput);
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'survey_reward:ent-1:2' }),
    );
  });

  it('returns the existing active run for a retried request while processing', async () => {
    const linked = {
      runId: 'run-live',
      status: 'queued',
      authorId: 'author-1',
      storyId: 'story-1',
      actionType: 'audiobook_generation',
      fundingSource: 'survey_reward',
      rewardEntitlementId: 'ent-1',
    };
    const { tx } = makeTx([
      [entitlement({ status: 'processing', attempts: 1, productRunId: 'run-live' })],
      [linked],
      [{ totalCredits: 0 }],
    ]);

    await expect(startProductGeneration(rewardInput)).resolves.toMatchObject({
      request: { runId: 'run-live' },
      duplicate: true,
    });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('rejects a request occupying a survey attempt key for another funding source', async () => {
    const { tx } = makeTx([
      [entitlement()],
      [{ ...input, runId: 'unrelated', fundingSource: 'credits' }],
    ]);
    await expect(startProductGeneration(rewardInput)).rejects.toMatchObject({
      code: 'entitlement_mismatch',
    });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });

  it.each([
    ['another author', { authorId: 'author-2' }, 'entitlement_forbidden'],
    ['a delivered gift', { status: 'delivered' }, 'entitlement_status'],
    ['an unselected gift', { status: 'eligible' }, 'entitlement_status'],
    ['an expired gift', { expiresAt: new Date(Date.now() - 1000) }, 'entitlement_expired'],
    ['another story', { storyId: 'story-2' }, 'entitlement_mismatch'],
    ['another reward type', { rewardType: 'pdf' }, 'entitlement_mismatch'],
  ])('rejects %s', async (_label, overrides, code) => {
    const { tx } = makeTx([[entitlement(overrides)]]);
    await expect(startProductGeneration(rewardInput)).rejects.toMatchObject({ code });
    await expect(startProductGeneration(rewardInput)).rejects.toBeInstanceOf(
      SurveyRewardFundingError,
    );
    expect(tx.insert).not.toHaveBeenCalled();
  });

  it('rejects a missing entitlement and refuses to start beside an active request', async () => {
    makeTx([[]]);
    await expect(startProductGeneration(rewardInput)).rejects.toMatchObject({
      code: 'entitlement_not_found',
    });

    const { tx } = makeTx([[entitlement()], [], [{ runId: 'run-paid', status: 'queued' }]]);
    await expect(startProductGeneration(rewardInput)).rejects.toMatchObject({
      code: 'product_in_progress',
    });
    expect(tx.insert).not.toHaveBeenCalled();
  });

  it('refuses a reward start that tries to spend credits', async () => {
    await expect(startProductGeneration({ ...rewardInput, creditsSpent: 5 })).rejects.toThrow(
      'cannot spend credits',
    );
  });

  it('compensates a reward-funded request by failing the entitlement, not by refunding', async () => {
    const request = {
      runId: 'run-1',
      status: 'pending',
      compensatedAt: null,
      authorId: 'author-1',
      storyId: 'story-1',
      actionType: 'audiobook_generation',
      creditsSpent: 0,
      fundingSource: 'survey_reward',
      rewardEntitlementId: 'ent-1',
      consent: null,
    };
    const { tx, updateSet } = makeTx([[request]]);

    await compensateProductGeneration('run-1', 'queue', 'pubsub_publish_failed');

    expect(tx.insert).not.toHaveBeenCalled();
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        failedAt: expect.any(Date),
        lastError: 'queue:pubsub_publish_failed',
      }),
    );
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', compensatedAt: expect.any(Date) }),
    );
  });
});
