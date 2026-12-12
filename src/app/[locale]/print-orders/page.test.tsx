/** @jest-environment node */
import PrintOrderPage from './[printRequestId]/page';
import PrintOrdersPage from './page';

const mockAuth = jest.fn();
const mockRedirect = jest.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`);
});
jest.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth() }));
jest.mock('next/navigation', () => ({
  redirect: (url: string) => mockRedirect(url),
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
jest.mock('@/components/print-order/PurchaserPrintOrders', () => ({
  __esModule: true,
  default: () => null,
}));

const printRequestId = 'c0ffee12-6847-4064-8e17-d3cd36267952';
const locale = 'pt-PT';

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.mockResolvedValue({ userId: null });
});

it.each([
  ['history', PrintOrdersPage, '/pt-PT/print-orders'],
  ['order from email', PrintOrderPage, `/pt-PT/print-orders/${printRequestId}`],
] as const)('preserves the localized %s as the sign-in return path', async (_, render, path) => {
  await expect(
    render({
      params: Promise.resolve({ locale, printRequestId }),
      searchParams: Promise.resolve({}),
    }),
  ).rejects.toThrow('REDIRECT:');

  const entry = new URL(mockRedirect.mock.calls[0][0], 'https://mythoria.pt');
  expect(entry.pathname).toBe('/pt-PT/sign-in');
  expect(entry.searchParams.get('auth_mode')).toBe('sign-in');
  expect(entry.searchParams.get('redirect')).toBe(path);
});

it('renders a generic client shell for a signed-in visitor', async () => {
  mockAuth.mockResolvedValue({ userId: 'purchaser' });
  const page = await PrintOrderPage({
    params: Promise.resolve({ locale, printRequestId }),
    searchParams: Promise.resolve({ proof: 'unavailable' }),
  });
  expect(page.props).toEqual({ orderId: printRequestId, proofUnavailable: true });
});

it('preserves a version-bound review link through sign-in', async () => {
  await expect(
    PrintOrderPage({
      params: Promise.resolve({ locale, printRequestId }),
      searchParams: Promise.resolve({ review: 'approve', version: '2' }),
    }),
  ).rejects.toThrow('REDIRECT:');
  const entry = new URL(mockRedirect.mock.calls[0][0], 'https://mythoria.pt');
  expect(entry.searchParams.get('redirect')).toBe(
    `/pt-PT/print-orders/${printRequestId}?review=approve&version=2`,
  );
});

it('rejects a malformed order ID before generating a sign-in redirect', async () => {
  await expect(
    PrintOrderPage({
      params: Promise.resolve({ locale, printRequestId: 'bad-input' }),
      searchParams: Promise.resolve({}),
    }),
  ).rejects.toThrow('NOT_FOUND');
  expect(mockRedirect).not.toHaveBeenCalled();
});
