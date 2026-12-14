import { act, renderHook, waitFor } from '@testing-library/react';
import { loadCheckout } from './checkout-client';
import { useDirectCheckout } from './useDirectCheckout';

jest.mock('next-intl', () => ({
  useLocale: () => 'en-US',
  useTranslations: () => (key: string) => key,
}));

const originalFetch = global.fetch;

afterEach(() => {
  history.replaceState(null, '', location.pathname);
  localStorage.clear();
  sessionStorage.clear();
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

it.each([true, false])(
  'reuses a consumed order from the original form with dispatchPending=%s',
  async (dispatchPending) => {
    history.replaceState(null, '', '?recoverOrder=order-1');
    // jsdom does not implement full-page navigation.
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        order: {
          id: 'order-1',
          requestKey: 'attempt-1',
          product: 'self_print',
          targetId: 'story-1',
          status: 'consumed',
          dispatchPending,
        },
        checkoutUrl: null,
      }),
    });
    const { result } = renderHook(() =>
      useDirectCheckout({ product: 'self_print', targetId: 'story-1' }),
    );
    await waitFor(() => expect(result.current.quote).toBeDefined());

    const action = {
      kind: 'self_print' as const,
      storyId: 'story-1',
      body: { emails: ['reader@example.test'] },
    };
    await act(() => result.current.purchase(action));

    expect(jest.mocked(global.fetch).mock.calls.map(([url]) => url)).toEqual([
      '/api/direct-payments/orders/order-1',
      '/api/direct-payments/orders/order-1',
    ]);
    if (dispatchPending) {
      expect(loadCheckout('attempt-1')).toMatchObject({ orderId: 'order-1', action });
    } else {
      expect(loadCheckout('attempt-1')).toBeNull();
    }
  },
);
