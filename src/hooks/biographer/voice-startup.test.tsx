import { act, renderHook } from '@testing-library/react';
import { useBiographerDictation } from './useBiographerDictation';
import { useBiographerLive } from './useBiographerLive';

jest.mock('@/utils/biographer/pending', () => ({ pendingSegments: async () => [] }));
const before = {
  AudioContext: globalThis.AudioContext,
  AudioWorkletNode: globalThis.AudioWorkletNode,
  WebSocket: globalThis.WebSocket,
  fetch: globalThis.fetch,
};
const mediaDevices = navigator.mediaDevices;
const resume = jest.fn(),
  close = jest.fn(),
  getUserMedia = jest.fn(),
  stop = jest.fn(),
  addModule = jest.fn();
const stream = { getTracks: () => [{ stop }] };
const reports: Record<string, unknown>[] = [];
class Context {
  resume = resume;
  close = close;
  audioWorklet = { addModule };
  createMediaStreamSource() {
    return { connect: jest.fn(), disconnect: jest.fn() };
  }
}
class Socket {
  static current: Socket;
  static OPEN = 1;
  readyState = 1;
  close = jest.fn();
  send = jest.fn();
  onopen?: () => void;
  onerror?: () => void;
  constructor() {
    Socket.current = this;
  }
}
const request = jest.fn();
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  reports.length = 0;
  resume.mockResolvedValue(undefined);
  close.mockResolvedValue(undefined);
  addModule.mockResolvedValue(undefined);
  getUserMedia.mockResolvedValue(stream);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.assign(globalThis, {
    AudioContext: Context,
    AudioWorkletNode: class {
      port = {};
      connect() {}
      disconnect() {}
    },
    WebSocket: Socket,
    fetch: jest.fn(async (path: string, options: RequestInit) => {
      if (path.endsWith('/voice-startup')) {
        reports.push(JSON.parse(String(options.body)));
        throw new Error('Audit offline');
      }
      return request(path, options);
    }),
  });
  request.mockResolvedValue({
    ok: true,
    json: async () => ({ sessionId: 'session', ticket: 'secret', liveUrl: 'wss://example.test' }),
  });
});
afterEach(() => {
  Object.assign(globalThis, before);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: mediaDevices });
  jest.useRealTimers();
});
function useVoice() {
  return useBiographerLive('project', 'author', jest.fn());
}

it.each([
  ['NotAllowedError', 'permission'],
  ['NotFoundError', 'missing'],
  ['NotReadableError', 'busy'],
])('reports %s safely before session creation', async (name, reason) => {
  getUserMedia.mockRejectedValueOnce(new DOMException('private-marker', name));
  const { result } = renderHook(useVoice);
  await act(async () => result.current.start());
  expect(resume.mock.invocationCallOrder[0]).toBeLessThan(getUserMedia.mock.invocationCallOrder[0]);
  expect(result.current.startupError).toBe(reason);
  expect(close).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
  expect(reports).toEqual([
    expect.objectContaining({ stage: 'microphone', outcome: reason, mode: 'live' }),
  ]);
  expect(JSON.stringify(reports)).not.toContain('private-marker');
});

it('releases a late microphone grant after timeout without stopping a new dictation', async () => {
  let grant!: (s: typeof stream) => void;
  getUserMedia.mockReturnValueOnce(
    new Promise((resolve) => {
      grant = resolve;
    }),
  );
  const { result, unmount } = renderHook(() =>
    useBiographerDictation('draft', 'project', 'author', jest.fn()),
  );
  await act(async () => {
    void result.current.start();
    await jest.advanceTimersByTimeAsync(30001);
  });
  expect(result.current.state).toBe('idle');
  expect(result.current.startupError).toBe('timeout');
  await act(async () => result.current.start());
  const lateStop = jest.fn();
  await act(async () => grant({ getTracks: () => [{ stop: lateStop }] }));
  expect(lateStop).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalled();
  expect(result.current.startupError).toBeUndefined();
  expect(result.current.state).toBe('recording');
  expect(reports.map((r) => r.outcome)).toEqual(['timeout', 'ready']);
  unmount();
  expect(stop).toHaveBeenCalledTimes(1);
});
it('stops stalled audio setup and suppresses a late worklet completion', async () => {
  let complete!: () => void;
  addModule.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      complete = resolve;
    }),
  );
  const { result } = renderHook(useVoice);
  await act(async () => {
    void result.current.start();
    await jest.advanceTimersByTimeAsync(10001);
  });
  await act(async () => complete());
  expect(result.current.startupError).toBe('timeout');
  expect(reports[0]).toMatchObject({ stage: 'worklet', outcome: 'timeout' });
  expect(request).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledTimes(1);
});
it('cancels the live session on a gateway timeout and ignores late socket errors', async () => {
  const { result } = renderHook(useVoice);
  await act(async () => result.current.start());
  const socket = Socket.current;
  act(() => {
    socket.onopen?.();
    jest.advanceTimersByTime(45001);
    socket.onerror?.();
  });
  expect(result.current.startupError).toBe('timeout');
  expect(socket.close).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenLastCalledWith(
    '/api/biographer/projects/project/sessions/session',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(reports).toEqual([expect.objectContaining({ stage: 'gateway', outcome: 'timeout' })]);
  expect(JSON.stringify(reports)).not.toContain('secret');
});
it('surfaces a spent allowance and permits a retry after the session is refused', async () => {
  request.mockResolvedValueOnce({ ok: false, status: 429 });
  const { result } = renderHook(useVoice);
  await act(async () => result.current.start());
  expect(result.current.startupError).toBe('allowance');
  await act(async () => result.current.start());
  expect(result.current.startupError).toBeUndefined();
  act(() => Socket.current.onerror?.());
  expect(result.current.startupError).toBe('connection');
  expect(reports.map((r) => r.outcome)).toEqual(['allowance', 'connection']);
});
