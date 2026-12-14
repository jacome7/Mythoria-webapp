import { act, renderHook, waitFor } from '@testing-library/react';
import { useProfileSave } from './useProfileSave';

const original = global.fetch;
const success = { ok: true, json: async () => ({ success: true }) };
afterEach(() => {
  global.fetch = original;
});

it('flushes only the last value for a field once on page hide', async () => {
  global.fetch = jest.fn().mockResolvedValue(success);
  const { result } = renderHook(() => useProfileSave());
  await act(async () => {
    result.current.save('mobilePhone', '1', 'owner');
    result.current.save('mobilePhone', '12', 'owner');
    window.dispatchEvent(new Event('pagehide'));
    await result.current.flush('mobilePhone');
  });
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(global.fetch).toHaveBeenCalledWith(
    '/api/profile',
    expect.objectContaining({
      method: 'PATCH',
      keepalive: true,
      body: JSON.stringify({ expectedAuthorId: 'owner', mobilePhone: '12' }),
    }),
  );
  expect(result.current.status.mobilePhone).toBe('saved');
});
it('flushes a pending deletion when leaving the profile', () => {
  global.fetch = jest.fn().mockResolvedValue(success);
  const { result, unmount } = renderHook(() => useProfileSave());
  act(() => result.current.save('fiscalNumber', null, 'owner'));
  unmount();
  expect(global.fetch).toHaveBeenCalledWith(
    '/api/profile',
    expect.objectContaining({
      body: JSON.stringify({ expectedAuthorId: 'owner', fiscalNumber: null }),
    }),
  );
});
it('requires both a successful HTTP status and an affirmative result, then allows a retry', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ...success, ok: false })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ success: false }) })
    .mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'invalid_pt_fiscal_number' }) })
    .mockResolvedValue(success);
  const { result } = renderHook(() => useProfileSave());
  for (const status of ['error', 'error', 'invalidFiscalNumber', 'saved']) {
    await act(async () => {
      result.current.save('fiscalNumber', 'PT123456789', 'owner', true);
    });
    expect(result.current.status.fiscalNumber).toBe(status);
  }
});
it('serializes a second save while letting other fields finish independently', async () => {
  let finish!: (value: unknown) => void;
  global.fetch = jest
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(success);
  const { result } = renderHook(() => useProfileSave());
  await act(async () => {
    result.current.save('mobilePhone', '1', 'owner', true);
    result.current.save('mobilePhone', '123', 'owner', true);
    result.current.save('countryOfOrigin', 'PT', 'owner', true);
  });
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(result.current.status).toEqual({ mobilePhone: 'saving', countryOfOrigin: 'saved' });
  await act(async () => finish({ ...success, ok: false }));
  await waitFor(() => expect(result.current.status.mobilePhone).toBe('saved'));
  expect(global.fetch).toHaveBeenLastCalledWith(
    '/api/profile',
    expect.objectContaining({
      body: JSON.stringify({ expectedAuthorId: 'owner', mobilePhone: '123' }),
    }),
  );
});
