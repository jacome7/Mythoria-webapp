import { NextRequest } from 'next/server';
import { POST } from './route';

const mockAuth = jest.fn();
const mockPrepare = jest.fn();
const mockActivate = jest.fn();
const reference = '00000000-0000-4000-8000-000000000001';
const secret = 'a'.repeat(43);
const choiceAt = Date.now() - 60_000;
const context = { clientId: '123.456', sessionId: Math.floor(choiceAt / 1000) };
const consent = encodeURIComponent(
  JSON.stringify({ version: 3, timestamp: choiceAt, state: { analytics_storage: 'granted' } }),
);

jest.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth() }));
jest.mock('@/lib/analytics/signup-handoff', () => ({
  SIGNUP_HANDOFF_MAX_AGE_SECONDS: 1800,
  authEntryCookie: (value: string) => `mythoria_auth_${value}`,
  signupHandoffCookie: (value: string) => `mythoria_signup_${value}`,
  beginSignupHandoff: (value: unknown) => mockPrepare(value),
  activateSignupHandoff: (value: unknown) => mockActivate(value),
}));

function request(body: unknown, { grant = true, bound = false } = {}) {
  return new NextRequest('https://mythoria.pt/api/analytics/attribution/signup', {
    method: 'POST',
    headers: {
      'sec-fetch-site': 'same-origin',
      cookie: `mythoria_attribution=${reference}${grant ? `; mythoria_consent=${consent}` : ''}${bound ? `; mythoria_auth_${reference}=${secret}` : ''}`,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  mockAuth.mockResolvedValue({ userId: null });
  mockPrepare.mockResolvedValue({ reference, secret });
  mockActivate.mockResolvedValue(true);
});

it('freezes the public session before sign-in with no signup start or signup cookie', async () => {
  const response = await POST(request({ action: 'prepare', analyticsContext: context }));
  await expect(response.json()).resolves.toEqual({ reference });
  expect(response.cookies.get(`mythoria_auth_${reference}`)).toMatchObject({
    httpOnly: true,
    maxAge: 1800,
  });
  expect(response.cookies.has(`mythoria_signup_${reference}`)).toBe(false);
  expect(mockPrepare).toHaveBeenCalledWith(
    expect.objectContaining({
      analyticsContext: context,
      prepareSignIn: true,
      consentVersion: 3,
      consentChoiceAt: new Date(choiceAt),
    }),
  );
  expect(mockActivate).not.toHaveBeenCalled();
});

it('creates an explicit signup from the prepared receipt without reading new session context', async () => {
  const response = await POST(
    request({ action: 'signup', authReference: reference }, { bound: true }),
  );
  await expect(response.json()).resolves.toEqual({ reference });
  expect(response.cookies.get(`mythoria_signup_${reference}`)).toMatchObject({
    httpOnly: true,
    maxAge: 1800,
  });
  expect(mockPrepare).not.toHaveBeenCalled();
  expect(mockActivate).toHaveBeenCalledWith(
    expect.objectContaining({ reference, secret, attributionId: reference }),
  );
});

it('creates a direct signup only with an eligible session and consent', async () => {
  expect((await POST(request({ action: 'signup' }))).status).toBe(202);
  expect(
    (await POST(request({ action: 'signup', analyticsContext: context }, { grant: false }))).status,
  ).toBe(202);
  expect((await POST(request({ action: 'signup', authReference: reference }))).status).toBe(202);
  expect(mockPrepare).not.toHaveBeenCalled();
  expect(mockActivate).not.toHaveBeenCalled();

  expect((await POST(request({ action: 'signup', analyticsContext: context }))).status).toBe(200);
  expect(mockPrepare).toHaveBeenCalledWith(expect.objectContaining({ prepareSignIn: false }));
  expect(mockActivate).toHaveBeenCalledTimes(1);
});

it('lets a restricted page request only the original cookie-bound receipt', async () => {
  expect((await POST(request({ action: 'signup', useExistingReceipt: true }))).status).toBe(200);
  expect(mockPrepare).toHaveBeenCalledWith(
    expect.objectContaining({ attributionId: reference, analyticsContext: undefined }),
  );
});
