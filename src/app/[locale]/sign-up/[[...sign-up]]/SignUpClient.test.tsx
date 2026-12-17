import { fireEvent, render, screen, waitFor } from '@testing-library/react';

let mockGranted = false;
jest.mock('@/lib/consent', () => ({
  getStoredConsent: () => (mockGranted ? { state: { analytics_storage: 'granted' } } : undefined),
}));
const mockClerkSignUp = jest.fn();
let mockSearch = new URLSearchParams();
const mockStartRegistration = jest.fn();

jest.mock('@/lib/analytics/auth-entry-client', () => ({
  startRegistration: (reference: string) => mockStartRegistration(reference),
}));

jest.mock('@clerk/nextjs', () => ({
  SignUp: (props: Record<string, unknown>) => {
    mockClerkSignUp(props);
    return (
      <>
        <input aria-label="Required choice" type="checkbox" required />
        <button type="button">Clerk sign up</button>
      </>
    );
  },
}));

jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearch,
}));

jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ src }: { src: string }) => <span data-image-src={src} />,
}));

import SignUpClient from './SignUpClient';

const translations = {
  title: 'Create',
  requiredChoice: 'Selecione esta opção para continuar.',
  subtitle: 'Subtitle',
  pageTitle: 'Register',
  pageSubtitle: 'Start here',
  features: {
    free: 'Free',
    character: 'Character',
    quality: 'Quality',
    creativity: 'Creativity',
  },
};

beforeEach(() => {
  mockGranted = false;
  mockSearch = new URLSearchParams();
  mockClerkSignUp.mockClear();
  mockStartRegistration.mockReset();
});

it('recovers a direct signup once and keeps its binding on reload', async () => {
  mockGranted = true;
  const reference = '00000000-0000-4000-8000-000000000001';
  window.history.replaceState(null, '', '/pt-PT/sign-up');
  mockStartRegistration.mockResolvedValue(reference);
  const first = render(
    <SignUpClient locale="pt-PT" translations={translations} leadSession={null} />,
  );
  await waitFor(() => expect(window.location.search).toContain('signup_ref=' + reference));
  first.unmount();
  mockSearch = new URLSearchParams(window.location.search);
  render(<SignUpClient locale="pt-PT" translations={translations} leadSession={null} />);
  expect(mockStartRegistration).toHaveBeenCalledTimes(1);
  expect(mockClerkSignUp.mock.calls.at(-1)![0].forceRedirectUrl).toContain(reference);
});

it('carries only the opaque signup reference to the successful Clerk return', () => {
  const signupRef = '00000000-0000-4000-8000-000000000001';
  mockSearch = new URLSearchParams({ signup_ref: signupRef });
  render(<SignUpClient locale="pt-PT" translations={translations} leadSession={null} />);
  const props = mockClerkSignUp.mock.calls.at(-1)![0];
  const destination = new URL(props.forceRedirectUrl, 'https://mythoria.pt');
  expect(destination.searchParams.get('signup_ref')).toBe(signupRef);
  expect(props.signInForceRedirectUrl).not.toContain('signup_ref');
});

it('keeps the selected package when an existing user switches from signup to login', () => {
  mockSearch = new URLSearchParams({ redirect: '/pt-PT/buy-credits?package=2' });
  render(<SignUpClient locale="pt-PT" translations={translations} leadSession={null} />);
  const props = mockClerkSignUp.mock.calls.at(-1)![0];
  const entry = new URL(props.signInUrl, 'https://mythoria.pt');
  expect(entry.pathname).toBe('/pt-PT/sign-in');
  expect(entry.searchParams.get('auth_mode')).toBe('sign-in');
  expect(entry.searchParams.get('redirect')).toContain('/pt-PT/buy-credits?package=2');
  expect(props.forceRedirectUrl).toContain('/pt-PT/buy-credits?package=2');
});

it('localizes a required checkbox and clears the error after selection', () => {
  render(<SignUpClient locale="pt-PT" translations={translations} leadSession={null} />);
  const check = screen.getByRole('checkbox') as HTMLInputElement;
  expect(check.checkValidity()).toBe(false);
  expect(check.validationMessage).toBe(translations.requiredChoice);
  fireEvent.click(check);
  expect(check.checkValidity()).toBe(true);
});

it('redeems a deliberate switch from Clerk with the original continuation', async () => {
  const reference = '00000000-0000-4000-8000-000000000001';
  mockSearch = new URLSearchParams({ auth_ref: reference, redirect: '/pt-PT/my-stories' });
  mockStartRegistration.mockResolvedValue(reference);
  render(<SignUpClient locale="pt-PT" translations={translations} leadSession={null} />);

  await waitFor(() => expect(mockClerkSignUp).toHaveBeenCalled());
  expect(mockStartRegistration).toHaveBeenCalledTimes(1);
  expect(mockStartRegistration).toHaveBeenCalledWith(reference);
  const props = mockClerkSignUp.mock.calls.at(-1)![0];
  const destination = new URL(props.forceRedirectUrl, 'https://mythoria.pt');
  expect(destination.pathname).toBe('/pt-PT/my-stories');
  expect(destination.searchParams.get('signup_ref')).toBe(reference);
  expect(destination.searchParams.has('auth_ref')).toBe(false);
});

it('allows a separately mounted signup form to retry after missing consent', () => {
  render(<SignUpClient locale="pt-PT" translations={translations} leadSession={null} />);
  // Clerk owns the form DOM, outside the host React event tracker.
  const form = document.createElement('form');
  const terms = document.createElement('input');
  terms.type = 'checkbox';
  terms.required = true;
  form.append(terms);
  screen.getByRole('checkbox').after(form);
  const submit = jest.fn((event: Event) => event.preventDefault());
  form.addEventListener('submit', submit);

  form.requestSubmit();
  expect(submit).not.toHaveBeenCalled();
  expect(terms.validationMessage).toBe(translations.requiredChoice);
  terms.click();
  form.requestSubmit();
  expect(submit).toHaveBeenCalledTimes(1);

  terms.click();
  expect(form.checkValidity()).toBe(false);
  terms.click();
  expect(form.checkValidity()).toBe(true);
});

it('does not clear validation errors owned by Clerk', () => {
  render(<SignUpClient locale="pt-PT" translations={translations} leadSession={null} />);
  const terms = screen.getByRole('checkbox') as HTMLInputElement;
  terms.setCustomValidity('Provider error');
  fireEvent.click(terms);
  expect(terms.validationMessage).toBe('Provider error');
});
