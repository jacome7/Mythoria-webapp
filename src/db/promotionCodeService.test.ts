/** @jest-environment node */
import { promotionCodeService } from './services';
describe('promotionCodeService.redeem', () => {
  it('rejects empty codes', async () => {
    expect(await promotionCodeService.redeem('author', '  ')).toEqual({
      ok: false,
      error: 'invalid_code',
    });
  });
  it('does not reopen an old redemption path during a pause', async () => {
    const env = jest.replaceProperty(process, 'env', {
      ...process.env,
      DIRECT_PAYMENTS_ENABLED: 'false',
    });
    try {
      expect(await promotionCodeService.redeem('author', 'abc')).toEqual({
        ok: false,
        error: 'payments_paused',
      });
    } finally {
      env.restore();
    }
  });
});
