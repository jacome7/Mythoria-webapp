import { render, screen } from '@testing-library/react';
import SignInClient from './SignInClient';

const mockClerkSignIn = jest.fn();
let mockSearch = new URLSearchParams();

jest.mock('@clerk/nextjs', () => ({
  SignIn: (props: Record<string, unknown>) => {
    mockClerkSignIn(props);
    return null;
  },
}));
jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
jest.mock('next/navigation', () => ({ useSearchParams: () => mockSearch }));

it('preserves the original reference for all signup switches and the login callback', () => {
  const reference = '00000000-0000-4000-8000-000000000001';
  mockSearch = new URLSearchParams({
    auth_ref: reference,
    redirect: '/pt-PT/buy-credits?package=2',
  });
  render(<SignInClient locale="pt-PT" />);

  const props = mockClerkSignIn.mock.calls.at(-1)![0];
  const source = 'https://mythoria.pt';
  const signupUrls = screen
    .getAllByRole('link', { name: 'createAccountLink' })
    .map((link) => link.getAttribute('href'));
  expect(signupUrls).toHaveLength(3);
  expect(new Set([...signupUrls, props.signUpUrl])).toEqual(new Set([props.signUpUrl]));
  const signupUrl = new URL(props.signUpUrl, source);
  expect(signupUrl.pathname).toBe('/pt-PT/sign-up');
  expect(signupUrl.searchParams.get('auth_ref')).toBe(reference);
  expect(signupUrl.searchParams.get('redirect')).toContain('/pt-PT/buy-credits?package=2');

  const loginReturn = new URL(props.forceRedirectUrl, source);
  expect(loginReturn.pathname).toBe('/pt-PT/buy-credits');
  expect(loginReturn.searchParams.get('package')).toBe('2');
  expect(loginReturn.searchParams.get('auth_ref')).toBe(reference);
  const signupReturn = new URL(props.signUpForceRedirectUrl, source);
  expect(signupReturn.searchParams.has('auth_ref')).toBe(false);
  expect(signupReturn.searchParams.get('signup_ref')).toBe(reference);
});
