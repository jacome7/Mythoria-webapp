/** @jest-environment node */
import { NextRequest } from 'next/server';
import { POST } from './route';
import { withMeasuredConnection } from '@/db';
jest.mock('@/db', () => ({ poolStats: () => ({}), withMeasuredConnection: jest.fn() }));
jest.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'signed-in' }) }));
jest.mock('@/lib/notifications/client', () => ({ notificationClient: {} }));
jest.mock('winston', () => ({
  createLogger: () => ({ warn: jest.fn(), log: jest.fn() }),
  format: { json: jest.fn() },
  transports: { Console: jest.fn() },
}));
const query = withMeasuredConnection as jest.Mock;
const request = new NextRequest('https://mythoria.pt/', {
  headers: { cookie: 'mythoria_email_campaign_attribution=22222222-2222-4222-8222-222222222222' },
});
beforeEach(() => query.mockReset());
it('skips all database calls without attribution', async () => {
  expect((await POST(new NextRequest('https://mythoria.pt'))).status).toBe(200);
  expect(query).not.toHaveBeenCalled();
});
it('limits nested connection failures to two calls', async () => {
  query.mockRejectedValue(
    new Error('private SQL', { cause: new Error('Connection terminated unexpectedly') }),
  );
  const response = await POST(request);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain('private');
  expect(query).toHaveBeenCalledTimes(2);
});
it('does not repeat permanent failures', async () => {
  query.mockRejectedValue(new Error('invalid query'));
  expect((await POST(request)).status).toBe(500);
  expect(query).toHaveBeenCalledTimes(1);
});
