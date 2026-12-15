import { render, waitFor } from '@testing-library/react';
import { useAuthTracking } from './useAuthTracking';

const reference = '00000000-0000-4000-8000-000000000001';
const fetchMock = jest.fn();
const originalFetch = globalThis.fetch;
let mockLoaded: boolean;
let mockSignedIn: boolean;
let mockGrant: { timestamp: number; state: { analytics_storage: string } } | undefined;
let mockWithdrawal: boolean;

jest.mock('@clerk/nextjs', () => ({
  useUser: () => ({ isLoaded: mockLoaded, isSignedIn: mockSignedIn }),
}));
jest.mock('next/navigation', () => ({ usePathname: () => window.location.pathname }));
jest.mock('@/lib/consent', () => ({ getStoredConsent: () => mockGrant }));
jest.mock('@/lib/analytics/receipt-client', () => ({
  hasPendingAnalyticsWithdrawal: () => mockWithdrawal,
}));

function AuthHarness() {
  useAuthTracking();
  return null;
}

beforeEach(() => {
  mockLoaded = true;
  mockSignedIn = true;
  mockWithdrawal = false;
  mockGrant = { timestamp: Date.now(), state: { analytics_storage: 'granted' } };
  fetchMock.mockReset().mockResolvedValue({ status: 200 });
  globalThis.fetch = fetchMock;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

it('consumes an explicit returning login callback even when Clerk hydrates as signed in', async () => {
  window.history.replaceState(null, '', `/en-US/my-stories?auth_ref=${reference}&private=sentinel`);
  render(<AuthHarness />);

  await waitFor(() => expect(window.location.search).toBe('?private=sentinel'));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/analytics/attribution/login',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ reference }),
    }),
  );
});

it('ignores a restored session and an in-place transition without a callback', () => {
  window.history.replaceState(null, '', '/en-US/my-stories');
  mockSignedIn = false;
  const { rerender } = render(<AuthHarness />);
  mockSignedIn = true;
  rerender(<AuthHarness />);
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(['withdrawal', 'no grant', 'new signup'])(
  'does not send a login on %s',
  async (scenario) => {
    if (scenario === 'withdrawal') mockWithdrawal = true;
    if (scenario === 'no grant') mockGrant = undefined;
    const signup = scenario === 'new signup' ? `&signup_ref=${reference}` : '';
    window.history.replaceState(null, '', `/en-US/my-stories?auth_ref=${reference}${signup}`);
    render(<AuthHarness />);

    await waitFor(() => expect(window.location.search).not.toContain('auth_ref'));
    expect(fetchMock).not.toHaveBeenCalled();
  },
);
