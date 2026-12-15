/** @jest-environment node */
import type { NextRequest } from 'next/server';
import { prepareDirectCheckout } from './direct-purchase';

const selectMock = jest.fn();
jest.mock('@/db', () => ({ db: { select: () => selectMock() } }));
jest.mock('@/lib/referrals/http', () => ({ linkReferralFromRequest: jest.fn() }));
jest.mock('@/lib/openai-ads/context', () => ({ resolveAdContextSafely: jest.fn() }));

it.each([undefined, 456, 123])(
  'requires a matching receipt on direct checkout for session %s',
  async (sessionId) => {
    const consent = {
      analyticsStorage: 'granted',
      adUserData: 'denied',
      adPersonalization: 'denied',
    };
    const choiceAt = new Date(Date.now() - 10);
    const cookie = encodeURIComponent(
      JSON.stringify({
        state: { analytics_storage: 'granted' },
        timestamp: choiceAt.getTime(),
        version: 3,
      }),
    );
    const request = {
      cookies: {
        get: (name: string) => ({ value: name === 'mythoria_consent' ? cookie : 'receipt' }),
      },
    } as unknown as NextRequest;
    const rows = [
      {
        attributionId: 'receipt',
        authorId: 'author',
        clientId: '123.456',
        sessionId: 123,
        engagementTimeMsec: 500,
        consent,
        consentVersion: 3,
        consentChoiceAt: choiceAt,
      },
    ];
    selectMock.mockReturnValue({ from: () => ({ where: () => ({ limit: async () => rows }) }) });
    const metadata = await prepareDirectCheckout(
      request,
      'author',
      sessionId ? { clientId: '123.456', sessionId, consent } : undefined,
    );
    expect('analytics' in metadata ? metadata.analytics?.session_id : undefined).toBe(
      sessionId === 123 ? 123 : undefined,
    );
  },
);
