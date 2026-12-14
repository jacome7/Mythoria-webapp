import { completeCheckout } from './complete-checkout';
import {
  loadCheckout,
  loadCheckoutLink,
  saveCheckout,
  saveCheckoutLink,
  saveConfirmedCheckout,
  type PendingCheckout,
} from './checkout-client';

jest.mock('@/lib/openai-ads/pixel', () => ({ trackOpenAiAdsEvent: jest.fn() }));
jest.mock('@/lib/analytics', () => ({
  getGoogleAnalyticsContext: jest.fn().mockResolvedValue(null),
}));

const originalFetch = global.fetch;

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  global.fetch = originalFetch;
});

it('retains the original action route after the tab session closes without storing its query or form data', () => {
  saveCheckoutLink('payment-1', '/en-US/stories/edit/story-1?prompt=private');
  saveCheckoutLink('payment-2', '/en-US/stories/edit/story-2');
  sessionStorage.clear();

  expect(loadCheckoutLink('payment-1')).toBe('/en-US/stories/edit/story-1');
  expect(loadCheckoutLink('payment-2')).toBe('/en-US/stories/edit/story-2');
  expect(loadCheckoutLink('another-payment')).toBeUndefined();
  expect(localStorage.getItem('mythoria:direct-payment:resume:payment-1')).not.toContain('private');
});

it('clears the previous result and restores the newly confirmed choices when the server reuses the order', () => {
  const previous: PendingCheckout = {
    requestKey: 'earlier-attempt',
    orderId: 'earlier-order',
    returnPath: '/en-US/payment-return?request=earlier-attempt',
    input: { product: 'audiobook', targetId: 'story-1' },
    action: { kind: 'audiobook', storyId: 'story-1', body: { voice: 'alloy' } },
    result: { jobId: 'failed-job' },
  };
  saveCheckout(previous);
  const action = { ...previous.action, body: { voice: 'zephyr' } };
  const next = { ...previous, requestKey: 'next-attempt', action, result: undefined };
  const returnPath = saveConfirmedCheckout(
    next,
    {
      id: 'earlier-order',
      requestKey: 'earlier-attempt',
      status: 'ready',
      product: 'audiobook',
      targetId: 'story-1',
      priceCents: 300,
      walletCents: 0,
      stripeCents: 300,
      isFree: false,
    },
    'en-US',
  );

  expect(returnPath).toBe('/en-US/payment-return?directOrderId=earlier-order');
  expect(loadCheckout('earlier-attempt')).toMatchObject({ action });
  expect(loadCheckout('earlier-attempt')?.result).toBeUndefined();
});

it('resumes the selected print delivery and copies with the direct order and a stable intent ID', async () => {
  const pending: PendingCheckout = {
    requestKey: 'browser-attempt',
    returnPath: '/en-US/payment-return?request=browser-attempt',
    input: { product: 'print', targetId: 'story-1' },
    action: {
      kind: 'print',
      storyId: 'story-1',
      body: {
        storyId: 'story-1',
        numberOfCopies: 2,
        deliveryPriority: 'faster',
        recipient: { name: 'Name', email: 'recipient@example.test' },
      },
    },
  };
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, request: { id: 'print-1' } }),
  });
  await expect(completeCheckout(pending, 'payment-1')).resolves.toMatchObject({
    printRequestId: 'print-1',
  });
  expect(global.fetch).toHaveBeenCalledWith(
    '/api/print-requests/checkout',
    expect.objectContaining({
      body: JSON.stringify({
        checkout: {
          ...pending.action.body,
          directOrderId: 'payment-1',
          analyticsContext: null,
          intentId: 'browser-attempt',
        },
      }),
    }),
  );
  const saved = loadCheckout('browser-attempt')!;
  expect(saved.action.body).toEqual({});
  await completeCheckout(saved, 'payment-1');
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

it('spends the purchased entitlement when restarting an edit after Stripe, without treating it as a product order', async () => {
  const pending: PendingCheckout = {
    requestKey: 'browser-attempt',
    returnPath: '/en-US/payment-return?request=browser-attempt',
    input: { product: 'text_edits' },
    action: {
      kind: 'text_edit',
      storyId: 'story-1',
      body: { scope: 'chapter', chapterNumber: 2, userRequest: 'Shorten the opening.' },
    },
  };
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ success: true, jobId: 'job-1' }) });
  await expect(completeCheckout(pending, 'payment-1')).resolves.toMatchObject({ jobId: 'job-1' });
  expect(global.fetch).toHaveBeenCalledWith(
    '/api/jobs/text-edit',
    expect.objectContaining({
      headers: expect.objectContaining({ 'Idempotency-Key': 'browser-attempt' }),
      body: JSON.stringify({ ...pending.action.body, storyId: 'story-1' }),
    }),
  );
});

it('preserves the strict body accepted by premium spread corrections', async () => {
  const pending: PendingCheckout = {
    requestKey: 'browser-attempt',
    returnPath: '/en-US/payment-return?request=browser-attempt',
    input: { product: 'image_edits' },
    action: {
      kind: 'premium_edit',
      storyId: 'story-1',
      body: {
        expectedRevision: 'edition-1',
        artworkInstructions: 'Use a red scarf.',
        maximumCredits: 0,
      },
    },
  };
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
  await completeCheckout(pending, 'payment-1');
  expect(global.fetch).toHaveBeenCalledWith(
    '/api/stories/story-1/premium/corrections',
    expect.objectContaining({
      body: JSON.stringify(pending.action.body),
    }),
  );
});

describe('translation destination after checkout', () => {
  const source = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const copy = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const pending: PendingCheckout = {
    requestKey: 'translation',
    returnPath: '/en-US/payment-return',
    input: { product: 'text_edits' },
    action: { kind: 'translate', storyId: source, body: { targetLocale: 'pt-PT' } },
  };
  const ok = (data: unknown) => ({ ok: true, json: async () => data });
  it.each([
    {},
    { success: true, story: { storyId: source } },
    { success: true, story: { storyId: 'invalid' } },
    { success: false, story: { storyId: copy } },
  ])('never falls back to translating the source on an invalid copy %j', async (response) => {
    global.fetch = jest.fn().mockResolvedValue(ok(response));
    await expect(completeCheckout(pending, 'order')).rejects.toThrow('invalid_copy');
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith('/api/my-stories/' + source, expect.anything());
  });
  it('resumes translation of the same copy after a failed job request', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(ok({ success: true, story: { storyId: copy } }))
      .mockResolvedValueOnce(ok({ success: false, error: 'job_error' }))
      .mockResolvedValue(ok({ success: true, jobId: 'job' }));
    await expect(completeCheckout(pending, 'order')).rejects.toThrow('job_error');
    const retry = loadCheckout(pending.requestKey)!;
    expect(retry.action).toMatchObject({ duplicate: false, storyId: copy });
    await expect(completeCheckout(retry, 'order')).resolves.toMatchObject({ storyId: copy });
    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(global.fetch).toHaveBeenLastCalledWith(
      '/api/jobs/translate-text',
      expect.objectContaining({ body: JSON.stringify({ targetLocale: 'pt-PT', storyId: copy }) }),
    );
  });
  it('keeps the copy ready for retry when launch returns no job', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(ok({ success: true, story: { storyId: copy } }))
      .mockResolvedValue(ok({ success: true }));
    await expect(completeCheckout(pending, 'order')).rejects.toThrow('invalid_translation_job');
    const saved = loadCheckout(pending.requestKey);
    expect(saved?.action.storyId).toBe(copy);
    expect(saved?.result).toBeUndefined();
  });
  it('targets the original when replacement was selected explicitly', async () => {
    global.fetch = jest.fn().mockResolvedValue(ok({ success: true, jobId: 'job' }));
    await expect(
      completeCheckout({ ...pending, action: { ...pending.action, duplicate: false } }, 'order'),
    ).resolves.toMatchObject({ storyId: source });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});
