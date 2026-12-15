import { creditService } from './services';
it('exposes historical balances and ledger entries read-only', () => {
  expect(Object.keys(creditService).sort()).toEqual(['getAuthorCreditBalance', 'getCreditHistory']);
});
