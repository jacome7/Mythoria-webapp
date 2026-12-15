import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { useState, type ComponentProps } from 'react';
import type { DirectQuote } from '@/components/direct-payments/checkout-client';
import { priceDirectPrint, type DirectPrintOptions } from '@/lib/direct-payments/catalog';
import PaymentStep from './PaymentStep';

jest.mock('@clerk/nextjs', () => ({
  useUser: () => ({
    user: {
      fullName: 'Test Recipient',
      primaryEmailAddress: { emailAddress: 'reader@example.org' },
    },
  }),
}));
jest.mock('next-intl', () => {
  const translate = (key: string) => key;
  return { useLocale: () => 'en-US', useTranslations: () => translate };
});
jest.mock('@/lib/analytics/checkout-client', () => ({ getCheckoutAnalytics: async () => ({}) }));

const originalFetch = global.fetch;
beforeAll(() =>
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true }),
);
beforeEach(() => sessionStorage.clear());
afterEach(() => {
  global.fetch = originalFetch;
});

const manual = { luluDefault: false, hardcoverAvailable: false };
const lulu = { luluDefault: true, hardcoverAvailable: false };
const withGround = { ...lulu, fasterDeliveryCents: 900 };
const square = {
  hardcoverAvailable: true,
  paperbackAvailable: false,
  squareEditionRevision: 'revision-1',
};

interface Settings {
  luluDefault: boolean;
  hardcoverAvailable: boolean;
  paperbackAvailable?: boolean;
  squareEditionRevision?: string;
  squareLuluCustomerCountries?: string[];
  automaticLuluRelease?: boolean;
  fasterDeliveryCents?: number | null;
}
interface Fixture {
  country?: string;
  address?: Partial<ComponentProps<typeof PaymentStep>['address']>;
  chapterCount?: number;
  showDeliveryRoles?: boolean;
  balanceCents?: number;
  directQuote?: DirectQuote;
  checkFasterDelivery?: (body: unknown) => number | null | Promise<number | null>;
  checkoutResult?: (body: unknown) => { ok: boolean; json(): Promise<unknown> };
}

async function show(settings: Settings, fixture: Fixture = {}) {
  const { country = 'PT', address = {}, showDeliveryRoles = false, balanceCents = 1000 } = fixture;
  const chapterCount = fixture.chapterCount ?? (settings.squareEditionRevision ? 9 : 3);
  const checkFasterDelivery =
    fixture.checkFasterDelivery ?? jest.fn(() => settings.fasterDeliveryCents ?? null);
  const onCheckout = jest.fn(
    fixture.checkoutResult ??
      (() => ({ ok: false, json: async () => ({ code: 'fixture_checkout_error' }) })),
  );
  const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/print-requests/options?storyId=story')
      return { ok: true, json: async () => settings };
    if (url === '/api/print-requests/options' && init?.method === 'POST') {
      const fasterDeliveryCents = await checkFasterDelivery(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ fasterDeliveryCents }) };
    }
    if (url === '/api/direct-payments/quote') {
      const { options }: { options: DirectPrintOptions } = JSON.parse(String(init?.body));
      const priceCents = priceDirectPrint(options, chapterCount);
      const walletCents = Math.min(priceCents, balanceCents);
      return {
        ok: true,
        json: async () =>
          fixture.directQuote ?? {
            priceCents,
            walletCents,
            stripeCents: priceCents - walletCents,
            balanceCents: balanceCents - walletCents,
            isFree: false,
          },
      };
    }
    if (url === '/api/direct-payments/checkout') return onCheckout(JSON.parse(String(init?.body)));
    throw new Error(`Unexpected endpoint: ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  function Checkout() {
    const [format, setFormat] =
      useState<ComponentProps<typeof PaymentStep>['selectedPrintingOption']>(null);
    const [deliveryPriority, setDeliveryPriority] =
      useState<ComponentProps<typeof PaymentStep>['deliveryPriority']>('normal');
    return (
      <PaymentStep
        story={{
          storyId: 'story',
          title: 'Fixture',
          synopsis: '',
          chapterCount,
          editionRevision: settings.squareEditionRevision,
        }}
        address={{
          addressId: 'fixture-address',
          country,
          line1: 'Fixture Street 1',
          city: 'City',
          postalCode: '00000',
          stateRegion: country === 'BR' ? 'RJ' : 'CMX',
          phone: '+351210000000',
          ...address,
        }}
        selectedPrintingOption={format}
        onSelectPrintingOption={setFormat}
        deliveryPriority={deliveryPriority}
        onSelectDeliveryPriority={setDeliveryPriority}
        onBack={() => {}}
        onEditionChanged={() => {}}
        showDeliveryRoles={showDeliveryRoles}
      />
    );
  }
  await act(async () => {
    render(<Checkout />);
  });
  return {
    onCheckout,
    place: await screen.findByRole('button', { name: 'buttons.placeOrder' }),
    checkFasterDelivery,
    fetchMock,
  };
}

async function confirm(place: HTMLElement, label = 'payAndContinue') {
  await waitFor(() => expect(place).toBeEnabled());
  fireEvent.click(place);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: label }));
}

it.each([
  { status: undefined, due: '€17.00', label: 'payAndContinue' },
  { status: 'ready' as const, due: '€0.00', label: 'resumeOrder' },
])(
  'uses the server total, applied balance and actual amount due ($status)',
  async ({ status, due, label }) => {
    const { place } = await show(manual, {
      directQuote: {
        status,
        priceCents: 2700,
        walletCents: 1000,
        stripeCents: 1700,
        balanceCents: 0,
        isFree: false,
      },
    });
    await waitFor(() => expect(place).toBeEnabled());
    fireEvent.click(place);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('payment.total').parentElement).toHaveTextContent('€27.00');
    expect(dialog.getByText('balanceApplied').parentElement).toHaveTextContent('€10.00');
    expect(dialog.getByText('dueToday').parentElement).toHaveTextContent(due);
    expect(dialog.getByRole('button', { name: label })).toBeEnabled();
    if (status === 'ready')
      expect(dialog.getByText('paymentReceived').parentElement).toHaveTextContent('€17.00');
  },
);

it.each([false, true])(
  'offers only paperback when hardcover is unavailable (Lulu %s)',
  async (luluDefault) => {
    const { fetchMock } = await show({ ...manual, luluDefault });
    expect(screen.queryByText('payment.hardcoverTitle')).not.toBeInTheDocument();
    expect(screen.getByText('payment.softcoverTitle')).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/pricing/services');
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/my-credits');
  },
);

it('allows a wallet-funded print with nothing due externally', async () => {
  const { place, onCheckout } = await show(manual, { balanceCents: 5000 });
  await waitFor(() => expect(place).toBeEnabled());
  expect(screen.getByText('dueToday').parentElement).toHaveTextContent('€0.00');
  await confirm(place, 'useBalance');
  await waitFor(() =>
    expect(onCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        expected: { priceCents: 2700, walletCents: 2700, stripeCents: 0 },
      }),
    ),
  );
});

it('quotes an available hardcover independently of legacy prices', async () => {
  const { place, onCheckout } = await show({ ...lulu, hardcoverAvailable: true });
  const select = screen.getByRole('combobox', { name: /payment.binding/ });
  expect(select).toHaveValue('printedSoftCover');
  fireEvent.change(select, { target: { value: 'printedHardCover' } });
  await confirm(place);
  await waitFor(() =>
    expect(onCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        options: { format: 'hardcover', copies: 1, delivery: 'mail' },
        expected: { priceCents: 3800, walletCents: 1000, stripeCents: 2800 },
      }),
    ),
  );
});

it.each([
  [false, []],
  [false, ['PT']],
  [true, ['PT']],
] as const)(
  'quotes square hardcover without a chapter surcharge (Lulu %s, eligible %s)',
  async (luluDefault, destinations) => {
    const { place, onCheckout } = await show({
      ...square,
      luluDefault,
      squareLuluCustomerCountries: [...destinations],
    });
    expect(screen.getByText('payment.squareHardcoverTitle')).toBeInTheDocument();
    expect(screen.queryByText('payment.softcoverTitle')).not.toBeInTheDocument();
    expect(screen.queryByText(/payment.includesFourChapters/)).not.toBeInTheDocument();
    expect(Boolean(screen.queryByLabelText('payment.recipientEmail'))).toBe(
      Boolean(destinations.length),
    );
    fireEvent.click(screen.getByRole('button', { name: '+' }));
    await confirm(place);
    await waitFor(() =>
      expect(onCheckout).toHaveBeenCalledWith(
        expect.objectContaining({
          options: { format: 'square', copies: 2, delivery: 'mail' },
          expected: { priceCents: 6700, walletCents: 1000, stripeCents: 5700 },
          printSelection: expect.objectContaining({
            printingOption: { serviceCode: 'printedHardCover', editionRevision: 'revision-1' },
          }),
        }),
      ),
    );
  },
);

it('blocks square checkout outside the pilot when Lulu is the default', async () => {
  const { place } = await show({
    ...square,
    luluDefault: true,
    squareLuluCustomerCountries: ['ES'],
  });
  expect(place).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('errors.destinationUnavailable');
  expect(screen.queryByLabelText('payment.recipientEmail')).toBeNull();
});

it('waits for destination and quantity availability and includes the Ground surcharge once', async () => {
  const { place, onCheckout, checkFasterDelivery } = await show(withGround, { chapterCount: 6 });
  const faster = screen.getByRole('radio', { name: 'delivery.faster' });
  expect(screen.getByRole('radio', { name: 'delivery.normal' })).toBeChecked();
  expect(faster).toBeDisabled();
  await waitFor(() => expect(faster).toBeEnabled());
  expect(checkFasterDelivery).toHaveBeenLastCalledWith(
    expect.objectContaining({
      shippingId: 'fixture-address',
      numberOfCopies: 1,
      printingOption: { serviceCode: 'printedSoftCover' },
      recipient: {
        name: 'Test Recipient',
        email: 'reader@example.org',
        phone_number: '+351210000000',
      },
    }),
  );
  fireEvent.click(faster);
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '3' } });
  expect(place).toBeDisabled();
  await waitFor(() => expect(place).toBeEnabled());
  expect(checkFasterDelivery).toHaveBeenLastCalledWith(
    expect.objectContaining({ numberOfCopies: 3 }),
  );
  expect(screen.getByText('+€9.00')).toBeInTheDocument();
  await confirm(place);
  await waitFor(() =>
    expect(onCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        expected: { priceCents: 7800, walletCents: 1000, stripeCents: 6800 },
        printSelection: expect.objectContaining({ deliveryPriority: 'faster', numberOfCopies: 3 }),
      }),
    ),
  );
});

it('returns to Normal when Faster is no longer available for the selected quantity', async () => {
  const checkFasterDelivery = jest.fn().mockReturnValueOnce(900).mockReturnValue(null);
  const { place, onCheckout } = await show(withGround, { checkFasterDelivery });
  const faster = screen.getByRole('radio', { name: 'delivery.faster' });
  await waitFor(() => expect(faster).toBeEnabled());
  fireEvent.click(faster);
  fireEvent.click(screen.getByRole('button', { name: '+' }));
  expect(place).toBeDisabled();
  await screen.findByText('delivery.unavailable');
  expect(faster).toBeDisabled();
  expect(screen.getByRole('radio', { name: 'delivery.normal' })).toBeChecked();
  expect(onCheckout).not.toHaveBeenCalled();
  await confirm(place);
  await waitFor(() =>
    expect(onCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ options: { format: 'softcover', copies: 2, delivery: 'mail' } }),
    ),
  );
});

it('ignores a late availability response for the old quantity', async () => {
  let finishOldQuote!: (cents: number) => void;
  const previousQuote = new Promise<number>((resolve) => {
    finishOldQuote = resolve;
  });
  const checkFasterDelivery = jest.fn().mockReturnValueOnce(previousQuote).mockReturnValue(null);
  await show(withGround, { checkFasterDelivery });
  await waitFor(() => expect(checkFasterDelivery).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '+' }));
  await screen.findByText('delivery.unavailable');
  await act(async () => finishOldQuote(900));
  expect(screen.getByRole('radio', { name: 'delivery.faster' })).toBeDisabled();
});

it('asks for confirmation again when the server changes the money quote', async () => {
  const checkoutResult = () => ({ ok: false, json: async () => ({ code: 'quote_changed' }) });
  const { place, onCheckout } = await show(manual, { checkoutResult });
  await confirm(place);
  await screen.findByText('quoteChanged');
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(place).toBeEnabled());
  expect(onCheckout).toHaveBeenCalledTimes(1);
});

it('retains the request key when a confirmed direct checkout response is lost', async () => {
  const checkoutResult = jest
    .fn()
    .mockImplementationOnce(() => {
      throw new Error('lost response');
    })
    .mockReturnValue({ ok: false, json: async () => ({ code: 'fixture_checkout_error' }) });
  const { place, onCheckout } = await show(manual, { checkoutResult });
  await confirm(place);
  await screen.findByText('checkoutError');
  await confirm(place);
  await waitFor(() => expect(onCheckout).toHaveBeenCalledTimes(2));
  expect(onCheckout.mock.calls[0][0]).toEqual(onCheckout.mock.calls[1][0]);
});

it.each([
  [true, true, 'automaticRelease'],
  [true, false, 'teamRelease'],
  [false, true, 'teamRelease'],
] as const)(
  'describes the configured proof and release path (Lulu %s, automatic %s)',
  async (luluDefault, automaticLuluRelease, expected) => {
    await show({ ...manual, luluDefault, automaticLuluRelease });
    expect(screen.getByText(new RegExp(`reviewPending.*${expected}`))).toBeInTheDocument();
    expect(screen.queryByText(/reviewHours/)).not.toBeInTheDocument();
  },
);

it.each(['BR', 'CL', 'MX'])(
  'requires the Lulu recipient tax identifier for %s',
  async (country) => {
    const { place, onCheckout } = await show(lulu, { country });
    expect(place).toBeDisabled();
    const tax = screen.getByLabelText('payment.taxId');
    fireEvent.change(tax, { target: { value: '  ' } });
    expect(place).toBeDisabled();
    fireEvent.change(tax, { target: { value: ' fixture-id ' } });
    await confirm(place);
    await waitFor(() =>
      expect(onCheckout).toHaveBeenCalledWith(
        expect.objectContaining({
          printSelection: expect.objectContaining({
            recipient: expect.objectContaining({ recipient_tax_id: 'fixture-id' }),
          }),
        }),
      ),
    );
  },
);

it('requires valid carrier email and submits the corrected recipient', async () => {
  const { place, onCheckout } = await show(lulu);
  expect(screen.queryByLabelText('payment.taxId')).toBeNull();
  const email = screen.getByLabelText('payment.recipientEmail');
  for (const value of ['', 'broken@']) {
    fireEvent.change(email, { target: { value } });
    expect(place).toBeDisabled();
  }
  fireEvent.change(email, { target: { value: 'gift@example.org' } });
  await confirm(place);
  await waitFor(() =>
    expect(onCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        printSelection: expect.objectContaining({
          recipient: expect.objectContaining({ email: 'gift@example.org' }),
        }),
      }),
    ),
  );
});

it.each([
  ['PT', { line2: 'A'.repeat(31) }, 'payment.addressTooLong'],
  ['ES', { stateRegion: '' }, 'payment.spanishProvinceRequired'],
] as const)(
  'asks the buyer to correct an invalid Lulu delivery address in %s',
  async (country, address, error) => {
    const { place } = await show(lulu, { country, address });
    expect(place).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(error);
  },
);

it('accepts a province name in Spain', async () => {
  const { place } = await show(lulu, { country: 'ES', address: { stateRegion: 'Madrid' } });
  expect(place).toBeEnabled();
});

it('keeps manual checkout available without Lulu carrier requirements', async () => {
  const { place, onCheckout, checkFasterDelivery } = await show(
    { ...withGround, luluDefault: false },
    { country: 'MX', address: { line2: 'A'.repeat(45), postalCode: '', stateRegion: undefined } },
  );
  expect(screen.queryByLabelText('payment.recipientEmail')).toBeNull();
  expect(screen.queryByLabelText('payment.taxId')).toBeNull();
  expect(screen.queryByRole('radio', { name: 'delivery.faster' })).toBeNull();
  expect(checkFasterDelivery).not.toHaveBeenCalled();
  await confirm(place);
  await waitFor(() => expect(onCheckout).toHaveBeenCalled());
  expect(onCheckout.mock.calls[0][0]).not.toHaveProperty('printSelection.recipient');
});

it('shows the purchaser proof address and submits deliberately entered gift delivery details', async () => {
  const { place, onCheckout } = await show(manual, {
    address: { line2: 'Floor 2' },
    showDeliveryRoles: true,
  });
  expect(place).toBeDisabled();
  expect(screen.getByText('reader@example.org')).toBeVisible();
  const role = screen.getByRole('combobox', { name: 'payment.deliveryRole' });
  fireEvent.change(role, { target: { value: 'purchaser' } });
  expect(screen.getByLabelText('payment.recipientEmail')).toHaveValue('reader@example.org');
  fireEvent.change(screen.getByLabelText('payment.recipientName'), {
    target: { value: 'My full name' },
  });
  fireEvent.change(role, { target: { value: 'someone_else' } });
  fireEvent.change(screen.getByLabelText('payment.recipientName'), {
    target: { value: 'Gift Recipient' },
  });
  fireEvent.change(role, { target: { value: 'purchaser' } });
  expect(screen.getByLabelText('payment.recipientName')).toHaveValue('My full name');
  fireEvent.change(role, { target: { value: 'someone_else' } });
  expect(screen.getByLabelText('payment.recipientName')).toHaveValue('Gift Recipient');
  expect(place).toBeDisabled();
  fireEvent.change(screen.getByLabelText('payment.recipientEmail'), {
    target: { value: 'gift@example.org' },
  });
  fireEvent.click(place);
  expect(screen.getByText('Floor 2')).toBeVisible();
  expect(screen.getByText('Portugal')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'payAndContinue' }));
  await waitFor(() =>
    expect(onCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        printSelection: expect.objectContaining({
          recipientSource: 'someone_else',
          recipient: { name: 'Gift Recipient', email: 'gift@example.org', phone_number: '' },
        }),
      }),
    ),
  );
});
