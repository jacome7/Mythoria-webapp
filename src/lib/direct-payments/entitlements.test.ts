/** @jest-environment node */
import { applyWalletEntry, type DirectTransaction } from './entitlements';
jest.mock('@/db', () => ({}));

describe('wallet request replay', () => {
  const grant = {
    authorId: 'a',
    amountCents: 500,
    kind: 'grant' as const,
    idempotencyKey: 'admin:key',
  };
  function duplicate() {
    return {
      insert: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      onConflictDoNothing: jest.fn().mockReturnThis(),
      returning: async () => [],
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: async () => [{ ...grant, orderId: null }],
      update: jest.fn(),
    } as unknown as DirectTransaction;
  }
  it('accepts a matching replay without crediting again', async () => {
    const tx = duplicate();
    await applyWalletEntry(tx, grant);
    expect(tx.update).not.toHaveBeenCalled();
  });
  it.each([{ amountCents: 1000 }, { orderId: 'different' }, { kind: 'release' as const }])(
    'rejects a conflicting replay %p',
    async (patch) => {
      const tx = duplicate();
      await expect(applyWalletEntry(tx, { ...grant, ...patch })).rejects.toMatchObject({
        code: 'wallet_entry_conflict',
        status: 409,
      });
      expect(tx.update).not.toHaveBeenCalled();
    },
  );
});
