/** @jest-environment node */
import { launchAudiobookWorkflow, launchSelfPrintWorkflow } from './product-launch';

const mockSgwFetch = jest.fn();
const mockPublish = jest.fn();
const mockCompensate = jest.fn();
const mockMarkQueued = jest.fn();
const mockUpdateStory = jest.fn();

jest.mock('@/db/services', () => ({
  storyService: { updateStory: (...args: unknown[]) => mockUpdateStory(...args) },
}));
jest.mock('@/lib/sgw-client', () => ({ sgwFetch: (...args: unknown[]) => mockSgwFetch(...args) }));
jest.mock('@/lib/pubsub', () => ({
  publishAudiobookRequest: (...args: unknown[]) => mockPublish(...args),
}));
jest.mock('@/lib/product-generation', () => ({
  compensateProductGeneration: (...args: unknown[]) => mockCompensate(...args),
  markProductGenerationQueued: (...args: unknown[]) => mockMarkQueued(...args),
}));

const storyId = 'story-1';
const runId = 'run-1';

afterEach(() => jest.restoreAllMocks());

describe('protected product launches', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  const audiobook = { storyId, runId, voice: 'Sulafat', includeBackgroundMusic: true };
  const selfPrint = {
    storyId,
    workflowId: runId,
    locale: 'en-US',
    recipients: [{ email: 'buyer@example.com' }],
    generateCMYK: true,
    requestedByAuthorId: 'owner',
    requestedByEmail: 'buyer@example.com',
  };

  it('reconciles an accepted audiobook by run ID after a publish timeout', async () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    mockPublish.mockRejectedValue(new Error('deadline exceeded'));
    mockSgwFetch.mockResolvedValue(Response.json({ run: { runId, storyId, status: 'running' } }));

    await expect(
      launchAudiobookWorkflow({ ...audiobook, preserveAmbiguous: true }),
    ).resolves.toEqual({ ok: true, messageId: runId });
    expect(mockSgwFetch).toHaveBeenCalledWith('/internal/runs/run-1', expect.anything());
    expect(mockCompensate).not.toHaveBeenCalled();
    expect(mockUpdateStory).not.toHaveBeenCalledWith(storyId, { audiobookStatus: null });
    expect(errorLog).toHaveBeenCalledWith(
      'Failed to publish audiobook request:',
      new Error('deadline exceeded'),
    );
  });

  it('keeps an unconfirmed publish retryable and skips another publish after recovery', async () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    mockPublish.mockRejectedValue(new Error('deadline exceeded'));
    mockSgwFetch.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    await expect(
      launchAudiobookWorkflow({ ...audiobook, preserveAmbiguous: true }),
    ).resolves.toEqual({ ok: false, retryable: true });

    mockSgwFetch.mockResolvedValueOnce(
      Response.json({ run: { runId, storyId, status: 'completed' } }),
    );
    await expect(
      launchAudiobookWorkflow({ ...audiobook, preserveAmbiguous: true, retry: true }),
    ).resolves.toEqual({ ok: true, messageId: runId });
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockCompensate).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledWith(
      'Failed to publish audiobook request:',
      new Error('deadline exceeded'),
    );
  });

  it('recovers the stored execution and delivery after an ambiguous standard PDF response', async () => {
    mockSgwFetch
      .mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          run: {
            runId,
            storyId,
            status: 'queued',
            gcpWorkflowExecution: 'execution-1',
            metadata: {
              selfPrintDispatch: { delivery: { recipients: [{ email: 'stored@example.com' }] } },
            },
          },
        }),
      );

    await expect(
      launchSelfPrintWorkflow({ ...selfPrint, preserveAmbiguous: true }),
    ).resolves.toMatchObject({
      ok: true,
      result: { executionId: 'execution-1', recipients: ['stored@example.com'] },
    });
    expect(mockMarkQueued).toHaveBeenCalledWith(runId, 'execution-1');
    expect(mockCompensate).not.toHaveBeenCalled();
  });

  it('sends a public story PDF to the buyer rather than the story author', async () => {
    mockSgwFetch.mockResolvedValueOnce(
      Response.json({
        success: true,
        executionId: 'execution-1',
        recipients: ['buyer@example.com', 'friend@example.com'],
      }),
    );
    await launchSelfPrintWorkflow({
      ...selfPrint,
      includeStoryAuthorEmail: false,
      recipients: [{ email: 'friend@example.com' }],
    });
    const request = JSON.parse(mockSgwFetch.mock.calls[0][1].body);
    expect(request.includeAuthorEmail).toBe(false);
    expect(request.recipients).toEqual([
      { email: 'buyer@example.com' },
      { email: 'friend@example.com' },
    ]);
  });

  it('keeps legacy-origin PDF funding when the transport is uncertain after cutover', async () => {
    process.env.DIRECT_PAYMENTS_ENABLED = 'true';
    const errorLog = jest.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    try {
      mockSgwFetch
        .mockRejectedValueOnce(new Error('connection reset'))
        .mockResolvedValueOnce(Response.json({}, { status: 404 }));
      await expect(launchSelfPrintWorkflow(selfPrint)).resolves.toEqual({
        ok: false,
        retryable: true,
      });
      expect(mockCompensate).not.toHaveBeenCalled();
    } finally {
      delete process.env.DIRECT_PAYMENTS_ENABLED;
    }
    expect(errorLog).toHaveBeenCalledWith(
      'Self-print workflow threw',
      expect.objectContaining({ error: new Error('connection reset') }),
    );
  });
});
