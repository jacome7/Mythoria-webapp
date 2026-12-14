import { render, screen } from '@testing-library/react';

import pt from '@/messages/pt-PT/DirectPayments.json';
import { CheckoutActionLabel } from './CheckoutActionLabel';
import { DirectPrice } from './DirectPrice';
import type { DirectQuote } from './checkout-client';

jest.mock('next-intl', () => ({
  useLocale: () => 'pt-PT',
  useTranslations: () => (key: keyof typeof pt.DirectPayments, values?: { amount: string }) =>
    String(pt.DirectPayments[key]).replace('{amount}', values?.amount ?? ''),
}));
const base: DirectQuote = {
  isFree: false,
  balanceCents: 500,
  priceCents: 2700,
  stripeCents: 2200,
  walletCents: 500,
};
it.each<[Partial<DirectQuote>, string, string]>([
  [{}, 'Pagar 22,00 €', '22,00 €'],
  [{ status: 'pending_payment' }, 'Retomar pagamento de 22,00 €', '22,00 €'],
  [{ status: 'consumed' }, 'Ver compra', '0,00 €'],
  [{ status: 'ready' }, 'Retomar pedido', '0,00 €'],
  [{ walletCents: 2700, stripeCents: 0 }, 'Usar 27,00 € do saldo', '0,00 €'],
  [
    { walletCents: 0, stripeCents: 0, isFree: true, priceCents: 0 },
    'Criar gratuitamente',
    '0,00 €',
  ],
])('confirms the external amount and action for %j', (changes, label, due) => {
  const quote = { ...base, ...changes };
  render(
    <>
      <DirectPrice quote={quote} />
      <button>
        <CheckoutActionLabel quote={quote} fallback="Continuar" generate={quote.isFree} />
      </button>
    </>,
  );
  expect(screen.getByRole('button')).toHaveTextContent(label);
  expect(screen.getByText('A pagar agora').parentElement).toHaveTextContent(due);
  if (quote.isFree)
    expect(screen.getByText('Oferta de boas-vindas').parentElement).toHaveTextContent('−5,00 €');
  expect(screen.queryByText(/morada de faturação/) !== null).toEqual(due !== '0,00 €');
});
