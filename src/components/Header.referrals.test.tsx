import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import Header from './Header';
import PrintOrderNavigationProvider from './print-order/PrintOrderNavigationProvider';

jest.mock('next/navigation', () => ({
  ...jest.requireActual('next/navigation'),
  useRouter: () => ({ push: jest.fn() }),
}));
let mockSignedIn = true;
jest.mock('@clerk/nextjs', () => {
  const Wrapper = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    useUser: () => ({
      isLoaded: true,
      isSignedIn: mockSignedIn,
      user: mockSignedIn ? { id: 'user-1' } : null,
    }),
    UserButton: Object.assign(Wrapper, {
      MenuItems: Wrapper,
      Link: ({ label, href }: { label: string; href: string }) => <a href={href}>{label}</a>,
      Action: () => null,
    }),
  };
});
jest.mock('next-intl', () => ({
  useLocale: () => 'pt-PT',
  useTranslations: () => (key: string) => key,
}));
jest.mock('./Header.module.css', () => ({}));
jest.mock('./LanguageSwitcher', () => () => null);
jest.mock('next/image', () => () => null);
jest.mock(
  './landing-pages/LandingCreationLink',
  () =>
    function MockLandingCreationLink({ children }: { children: ReactNode }) {
      return <span>{children}</span>;
    },
);

const originalFetch = global.fetch;
const mockFetch = jest.fn();
beforeEach(() => {
  mockSignedIn = true;
  mockFetch.mockReset();
  global.fetch = mockFetch;
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});

it('adds the localized portal link for an eligible referral owner', async () => {
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ hasAccess: true }) });
  render(<Header />);
  expect(await screen.findByRole('link', { name: 'navigation.referrals' })).toHaveAttribute(
    'href',
    '/pt-PT/referrals',
  );
});

it.each([false, null])(
  'hides the portal link for a non-owner or failed access check (%s)',
  async (hasAccess) => {
    mockFetch.mockResolvedValue({ ok: hasAccess !== null, json: async () => ({ hasAccess }) });
    render(<Header />);
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: 'navigation.referrals' })).not.toBeInTheDocument();
  },
);

it('adds the localized Print orders menu item for purchasers', async () => {
  mockFetch.mockImplementation(async (path: string) => ({
    ok: true,
    json: async () => (path === '/api/print-orders/availability' ? { hasPrintOrders: true } : {}),
  }));
  render(
    <PrintOrderNavigationProvider>
      <Header />
    </PrintOrderNavigationProvider>,
  );
  expect(await screen.findByRole('link', { name: 'orders.title' })).toHaveAttribute(
    'href',
    '/pt-PT/print-orders',
  );
});

it('does not request membership or print order history for anonymous visitors', () => {
  mockSignedIn = false;
  render(
    <PrintOrderNavigationProvider>
      <Header />
    </PrintOrderNavigationProvider>,
  );
  expect(screen.queryByRole('link', { name: 'orders.title' })).not.toBeInTheDocument();
  expect(mockFetch).not.toHaveBeenCalled();
  expect(screen.queryByRole('link', { name: 'navigation.referrals' })).not.toBeInTheDocument();
});

it('opens and closes the mobile navigation and restores focus on Escape', () => {
  mockSignedIn = false;
  render(<Header />);

  const toggle = screen.getByRole('button', { name: 'openMenu' });
  const panel = document.getElementById(toggle.getAttribute('aria-controls')!);
  expect(panel).not.toBeVisible();
  expect(toggle).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(toggle);
  expect(toggle).toHaveAccessibleName('closeMenu');
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(panel).toBeVisible();
  expect(within(panel!).getByRole('link', { name: 'navigation.partners' })).toHaveAttribute(
    'href',
    '/pt-PT/partners',
  );

  const pricing = within(panel!).getByRole('link', { name: 'navigation.pricing' });
  act(() => pricing.focus());
  fireEvent.keyDown(pricing, { key: 'Escape' });
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAccessibleName('openMenu');
  expect(toggle).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(panel).not.toBeVisible();

  fireEvent.click(toggle);
  fireEvent.pointerDown(document.body);
  expect(panel).not.toBeVisible();
});
