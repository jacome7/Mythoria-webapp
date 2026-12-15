import { fireEvent, render, screen } from '@testing-library/react';

const mockClerkSignUp = jest.fn();
let mockSearch = new URLSearchParams();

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
  mockSearch = new URLSearchParams();
  mockClerkSignUp.mockClear();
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
