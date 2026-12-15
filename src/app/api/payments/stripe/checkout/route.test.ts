/** @jest-environment node */
import { POST } from './route';
import { GET as balance } from '@/app/api/credits/balance/route';
import { GET as history } from '@/app/api/my-credits/route';
import { GET as packages } from '@/app/api/pricing/credit-packages/route';
it.each(['false', 'true'])('retires all cart and balance endpoints with flag %s', async (flag) => {
  const env = jest.replaceProperty(process, 'env', {
    ...process.env,
    DIRECT_PAYMENTS_ENABLED: flag,
  });
  try {
    for (const handler of [POST, balance, history, packages])
      expect((await handler()).status).toBe(410);
  } finally {
    env.restore();
  }
});
