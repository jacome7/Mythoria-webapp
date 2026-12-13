export const stages = [
  'preflight',
  'context',
  'microphone',
  'resume',
  'worklet',
  'session',
  'socket',
  'gateway',
  'capture',
] as const;
export type Stage = (typeof stages)[number];
export const failures = [
  'permission',
  'missing',
  'busy',
  'unsupported',
  'audio',
  'offline',
  'timeout',
  'connection',
  'signIn',
  'paused',
  'allowance',
] as const;
export type VoiceFailure = (typeof failures)[number];

type Outcome = 'ready' | 'cancelled' | VoiceFailure;
type Resources = { stream?: MediaStream; context?: AudioContext };

function microphoneFailure(error: unknown): VoiceFailure {
  switch (error instanceof Error || error instanceof DOMException ? error.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'permission';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'missing';
    case 'NotReadableError':
    case 'AbortError':
      return 'busy';
    default:
      return 'audio';
  }
}

// One bounded report per attempt. Never pass exception messages, user IDs,
// device labels, URLs, tickets, audio, or conversation data to this endpoint.
export class VoiceStartup {
  private readonly started = performance.now();
  private readonly attemptId = globalThis.crypto?.randomUUID?.();
  private readonly times: Partial<Record<Stage, number>> = { preflight: 0 };
  private stage: Stage = 'preflight';
  private timer?: ReturnType<typeof setTimeout>;
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private finished = false;

  constructor(
    private readonly mode: 'live' | 'dictation',
    private readonly onFailure: (failure: VoiceFailure) => void,
  ) {}

  enter(stage: Stage, timeoutMs = 10000) {
    if (this.finished) return;
    this.stage = stage;
    this.times[stage] = Math.round(performance.now() - this.started);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fail('timeout'), timeoutMs);
  }

  finish(outcome: Outcome) {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.timer);
    if (outcome !== 'ready') this.controller.abort();
    void this.audit(outcome).catch(() => undefined);
  }

  private async audit(outcome: Outcome) {
    await fetch('/api/biographer/voice-startup', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        attemptId: this.attemptId,
        mode: this.mode,
        stage: this.stage,
        outcome,
        elapsedMs: Math.round(performance.now() - this.started),
        times: this.times,
      }),
    });
  }

  fail(reason: VoiceFailure = 'audio') {
    if (this.finished) return;
    this.finish(reason);
    this.onFailure(reason);
  }

  async prepare(resources: Resources) {
    if (!navigator.onLine || document.visibilityState !== 'visible') return this.fail('offline');
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof AudioContext === 'undefined' ||
      !globalThis.crypto?.randomUUID ||
      typeof AudioWorkletNode === 'undefined' ||
      (this.mode === 'live' && typeof WebSocket === 'undefined')
    )
      return this.fail('unsupported');
    this.enter('context');
    const context = new AudioContext();
    resources.context = context;
    if (!context.audioWorklet?.addModule || context.sampleRate < 16000)
      return this.fail('unsupported');

    // Keep resume and the permission request in the original tap activation.
    // Either may settle long after cancellation or after the user retries.
    const resumed = context.resume().catch(() => {
      this.enter('resume');
      this.fail('audio');
    });
    this.enter('microphone', 30000);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: this.mode === 'live' ? { echoCancellation: true, noiseSuppression: true } : true,
        video: false,
      });
    } catch (error) {
      return this.fail(microphoneFailure(error));
    }
    if (this.signal.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    resources.stream = stream;
    this.enter('resume');
    await resumed;
    if (this.signal.aborted) return;
    if (context.state && context.state !== 'running') return this.fail('audio');
    this.enter('worklet');
    await context.audioWorklet.addModule('/audio/biographer-capture.js');
    if (this.signal.aborted) return;
    return { stream, context };
  }
}
