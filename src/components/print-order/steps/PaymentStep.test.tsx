import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { DirectPaymentsProvider } from '@/components/direct-payments/DirectPaymentsProvider';
import type { DirectQuote } from '@/components/direct-payments/checkout-client';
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
  const translate = (key: string, values?: Record<string, string | number>) =>
    values?.count === undefined ? key : `${key} ${values.count}`;
  return { useLocale: () => 'en-US', useTranslations: () => translate };
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});
type Settings = {
  luluDefault: boolean;
  hardcoverAvailable: boolean;
  paperbackAvailable?: boolean;
  squareEditionRevision?: string;
  squareLuluCustomerCountries?: string[];
  automaticLuluRelease?: boolean;
  fasterDeliveryCredits?: number | null;
  directQuote?: DirectQuote;
};
async function show(
  settings: Settings,
  hardPriceActive: boolean,
  country = 'PT',
  address: Partial<ComponentProps<typeof PaymentStep>['address']> = {},
  showDeliveryRoles = false,
  balance = 100,
  checkFasterDelivery = jest.fn<number | null | Promise<number | null>, [unknown]>(
    () => settings.fasterDeliveryCredits ?? null,
  ),
) {
  const onPlaceOrder = jest.fn();
  const payloads: Record<string, unknown> = {
    '/api/print-requests/options?storyId=story': settings,
    '/api/pricing/services': {
      services: [
        { serviceCode: 'printedSoftCover', cost: 5, isActive: true },
        { serviceCode: 'printedHardCover', cost: 12, isActive: hardPriceActive },
        { serviceCode: 'extraBookCopy', cost: 4, isActive: true },
        { serviceCode: 'extraChapterCost', cost: 7, isActive: true },
        { serviceCode: 'shippingCost', cost: 2, isActive: true },
      ],
    },
    '/api/my-credits': { currentBalance: balance },
    ...(settings.directQuote && { '/api/direct-payments/quote': settings.directQuote }),
  };
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/print-requests/options' && init?.method === 'POST') {
      const fasterDeliveryCredits = await checkFasterDelivery(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ fasterDeliveryCredits }) };
    }
    if (!(url in payloads)) throw new Error('Unexpected endpoint');
    return { ok: true, json: async () => payloads[url] };
  }) as unknown as typeof fetch;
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
          authorId: 'author',
          synopsis: '',
          chapterCount: settings.squareEditionRevision ? 9 : 3,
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
        onPlaceOrder={onPlaceOrder}
        loading={false}
        showDeliveryRoles={showDeliveryRoles}
      />
    );
  }
  await act(async () => {
    render(
      <DirectPaymentsProvider enabled={Boolean(settings.directQuote)}>
        <Checkout />
      </DirectPaymentsProvider>,
    );
  });
  const place = await screen.findByRole('button', { name: 'buttons.placeOrder' });
  return { onPlaceOrder, place, checkFasterDelivery };
}

it.each([
  { status: undefined, due: '€17.00', label: 'payAndContinue' },
  { status: 'ready' as const, due: '€0.00', label: 'resumeOrder' },
])(
  'confirms euros and due amount for a print quote in state $status',
  async ({ status, due, label }) => {
    const { place } = await show(
      {
        luluDefault: false,
        hardcoverAvailable: false,
        directQuote: {
          status,
          priceCents: 2700,
          walletCents: 1000,
          stripeCents: 1700,
          balanceCents: 0,
          isFree: false,
        },
      },
      false,
    );

    await waitFor(() => expect(place).toBeEnabled());
    fireEvent.click(place);
    const confirmation = within(screen.getByRole('dialog', { name: 'payment.confirmOrder' }));
    expect(confirmation.getByText('payment.total').parentElement).toHaveTextContent('€27.00');
    expect(confirmation.getByText('balanceApplied').parentElement).toHaveTextContent('€10.00');
    expect(confirmation.getByText('dueToday').parentElement).toHaveTextContent(due);
    expect(confirmation.getByRole('button', { name: label })).toBeEnabled();
    if (status === 'ready')
      expect(confirmation.getByText('paymentReceived').parentElement).toHaveTextContent('€17.00');
  },
);

it.each([
  { luluDefault: false, hardcoverAvailable: false, active: true },
  { luluDefault: true, hardcoverAvailable: false, active: true },
  { luluDefault: true, hardcoverAvailable: true, active: false },
])(
  'offers only paperback for settings $luluDefault/$hardcoverAvailable and active hardcover price $active',
  async ({ luluDefault, hardcoverAvailable, active }) => {
    await show({ luluDefault, hardcoverAvailable }, active);
    expect(screen.queryByText('payment.hardcoverTitle')).not.toBeInTheDocument();
    expect(screen.getByText('payment.softcoverTitle')).toBeInTheDocument();
  },
);

it.each([
  { luluDefault: false, destinations: [] },
  { luluDefault: false, destinations: ['PT'] },
  { luluDefault: true, destinations: ['PT'] },
])(
  'offers only square hardcover and requires carrier details for the $destinations pilot (default Lulu $luluDefault)',
  async ({ luluDefault, destinations }) => {
    const { place, onPlaceOrder } = await show(
      {
        luluDefault,
        hardcoverAvailable: true,
        paperbackAvailable: false,
        squareEditionRevision: 'revision-1',
        squareLuluCustomerCountries: destinations,
      },
      true,
    );
    expect(screen.getByText('payment.squareHardcoverTitle')).toBeInTheDocument();
    expect(screen.queryByText('payment.softcoverTitle')).not.toBeInTheDocument();
    expect(screen.queryByText(/payment.includesFourChapters/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+' }));
    fireEvent.click(place);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    expect(onPlaceOrder).toHaveBeenCalledWith({
      numberOfCopies: 2,
      totalCost: 18,
      deliveryPriority: 'normal',
      breakdown: {
        basePrice: 12,
        extraChaptersCost: 0,
        extraCopiesCost: 4,
        shippingCost: 2,
        fasterDeliveryCredits: 0,
      },
      recipient: destinations.length
        ? {
            name: 'Test Recipient',
            email: 'reader@example.org',
            phone_number: '+351210000000',
          }
        : undefined,
    });
  },
);
it('blocks square checkout outside the pilot when Lulu is the default', async () => {
  const { place } = await show(
    {
      luluDefault: true,
      hardcoverAvailable: true,
      paperbackAvailable: false,
      squareEditionRevision: 'revision-1',
      squareLuluCustomerCountries: ['ES'],
    },
    true,
  );
  expect(place).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('errors.destinationUnavailable');
  expect(screen.queryByLabelText('payment.recipientEmail')).toBeNull();
});

const fasterDeliverySettings: Settings = {
  luluDefault: true,
  hardcoverAvailable: false,
  fasterDeliveryCredits: 9,
};

it('defaults to Normal and charges the verified Faster surcharge once for multiple copies', async () => {
  const { place, onPlaceOrder, checkFasterDelivery } = await show(fasterDeliverySettings, false);
  const normal = screen.getByRole('radio', { name: 'delivery.normal' });
  const faster = screen.getByRole('radio', { name: 'delivery.faster' });
  expect(normal).toBeChecked();
  expect(faster).toBeDisabled();
  await waitFor(() => expect(faster).toBeEnabled());
  expect(checkFasterDelivery).toHaveBeenLastCalledWith({
    storyId: 'story',
    shippingId: 'fixture-address',
    printingOption: { serviceCode: 'printedSoftCover' },
    numberOfCopies: 1,
    recipient: {
      name: 'Test Recipient',
      email: 'reader@example.org',
      phone_number: '+351210000000',
    },
  });

  fireEvent.click(faster);
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '3' } });
  expect(place).toBeDisabled();
  await waitFor(() => expect(place).toBeEnabled());
  expect(checkFasterDelivery).toHaveBeenLastCalledWith(
    expect.objectContaining({ numberOfCopies: 3 }),
  );
  expect(faster).toBeChecked();
  expect(screen.getByText('delivery.extraCredits 9')).toBeInTheDocument();
  fireEvent.click(place);
  expect(screen.getByText('payment.confirmOrderDescription 24')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  expect(onPlaceOrder).toHaveBeenCalledWith(
    expect.objectContaining({
      deliveryPriority: 'faster',
      numberOfCopies: 3,
      totalCost: 24,
      breakdown: expect.objectContaining({ shippingCost: 2, fasterDeliveryCredits: 9 }),
    }),
  );
});

it('shows the credit shortfall including Faster and allows Normal with the same balance', async () => {
  const { place } = await show(fasterDeliverySettings, false, 'PT', {}, false, 10);
  const faster = screen.getByRole('radio', { name: 'delivery.faster' });
  await waitFor(() => expect(faster).toBeEnabled());
  fireEvent.click(faster);
  expect(screen.getByText('payment.needMoreCredits 6')).toBeInTheDocument();
  expect(place).toBeDisabled();
  fireEvent.click(screen.getByRole('radio', { name: 'delivery.normal' }));
  expect(screen.queryByText('payment.needMoreCredits 6')).toBeNull();
  expect(place).toBeEnabled();
});

it('requires a new choice after Faster is unavailable for the updated order', async () => {
  const checkFasterDelivery = jest.fn().mockReturnValueOnce(9).mockReturnValue(null);
  const { place } = await show(
    fasterDeliverySettings,
    false,
    'PT',
    {},
    false,
    100,
    checkFasterDelivery,
  );
  const faster = screen.getByRole('radio', { name: 'delivery.faster' });
  await waitFor(() => expect(faster).toBeEnabled());
  fireEvent.click(faster);
  fireEvent.click(screen.getByRole('button', { name: '+' }));
  expect(place).toBeDisabled();
  await screen.findByText('delivery.unavailable');
  expect(faster).toBeDisabled();
  expect(screen.getByRole('radio', { name: 'delivery.normal' })).toBeChecked();
  expect(place).toBeEnabled();
});

it('keeps the existing shipping flow for a manual printer', async () => {
  const { checkFasterDelivery } = await show(
    { ...fasterDeliverySettings, luluDefault: false },
    false,
  );
  expect(screen.queryByRole('radio', { name: 'delivery.faster' })).toBeNull();
  expect(checkFasterDelivery).not.toHaveBeenCalled();
});

it('ignores a quote response for the previous quantity even if it returns last', async () => {
  let resolvePreviousQuote!: (credits: number) => void;
  const previousQuote = new Promise<number>((resolve) => {
    resolvePreviousQuote = resolve;
  });
  const checkFasterDelivery = jest.fn().mockReturnValueOnce(previousQuote).mockReturnValue(null);
  await show(fasterDeliverySettings, false, 'PT', {}, false, 100, checkFasterDelivery);
  await waitFor(() => expect(checkFasterDelivery).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '+' }));
  await screen.findByText('delivery.unavailable');
  await act(async () => resolvePreviousQuote(9));
  expect(screen.getByRole('radio', { name: 'delivery.faster' })).toBeDisabled();
});
it('allows a priced, available hardcover to be confirmed at its own credit price', async () => {
  const { place, onPlaceOrder } = await show({ luluDefault: true, hardcoverAvailable: true }, true);
  const select = screen.getByRole('combobox', { name: /payment.binding/ });
  expect(select).toHaveValue('printedSoftCover');
  await act(async () => {
    fireEvent.change(select, { target: { value: 'printedHardCover' } });
  });
  expect(select).toHaveValue('printedHardCover');
  fireEvent.click(place);
  expect(screen.getByText('payment.confirmOrderDescription 14')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  expect(onPlaceOrder).toHaveBeenCalledWith(
    expect.objectContaining({
      totalCost: 14,
      breakdown: expect.objectContaining({ basePrice: 12 }),
    }),
  );
});
it.each([
  [true, true, 'automaticRelease'],
  [true, false, 'teamRelease'],
  [false, true, 'teamRelease'],
] as const)(
  'describes the available print path for Lulu %s and automatic sending %s',
  async (luluDefault, automaticLuluRelease, expected) => {
    await show({ luluDefault, automaticLuluRelease, hardcoverAvailable: false }, false);

    expect(screen.getByText(new RegExp(`reviewPending.*${expected}`))).toBeInTheDocument();
    expect(screen.queryByText(/reviewHours/)).not.toBeInTheDocument();
  },
);
it.each(['BR', 'CL', 'MX'])(
  'requires a recipient tax identifier for a Lulu shipment to %s',
  async (country) => {
    const { place, onPlaceOrder } = await show(
      { luluDefault: true, hardcoverAvailable: false },
      false,
      country,
    );
    expect(place).toBeDisabled();
    const tax = screen.getByLabelText('payment.taxId');
    fireEvent.change(tax, { target: { value: '  ' } });
    expect(place).toBeDisabled();
    fireEvent.change(tax, { target: { value: ' fixture-id ' } });
    expect(place).toBeEnabled();
    fireEvent.click(place);
    fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
    expect(onPlaceOrder.mock.calls[0][0].recipient.recipient_tax_id).toBe('fixture-id');
  },
);
it('requires a valid Lulu carrier email and uses the recipient’s corrected address', async () => {
  const { place, onPlaceOrder } = await show(
    { luluDefault: true, hardcoverAvailable: false },
    false,
  );
  expect(screen.queryByLabelText('payment.taxId')).toBeNull();
  const email = screen.getByLabelText('payment.recipientEmail');
  for (const value of ['', 'broken@']) {
    fireEvent.change(email, { target: { value } });
    expect(place).toBeDisabled();
  }
  fireEvent.change(email, { target: { value: 'gift@example.org' } });
  expect(place).toBeEnabled();
  fireEvent.click(place);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  expect(onPlaceOrder.mock.calls[0][0].recipient).toEqual({
    name: 'Test Recipient',
    email: 'gift@example.org',
    phone_number: '+351210000000',
  });
});
it('blocks a Lulu checkout and explains how to shorten an overlong address', async () => {
  const { place } = await show({ luluDefault: true, hardcoverAvailable: false }, false, 'PT', {
    line2: 'A'.repeat(31),
  });
  expect(place).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('payment.addressTooLong');
});

it('asks for a province in a Lulu checkout in Spain', async () => {
  const { place } = await show({ luluDefault: true, hardcoverAvailable: false }, false, 'ES', {
    stateRegion: '',
  });
  expect(place).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('payment.spanishProvinceRequired');
});

it('accepts a province name in a Lulu checkout in Spain', async () => {
  const { place } = await show({ luluDefault: true, hardcoverAvailable: false }, false, 'ES', {
    stateRegion: 'Madrid',
  });
  expect(place).toBeEnabled();
});

it('keeps manual checkout available without collecting a carrier email or tax identifier', async () => {
  const { place, onPlaceOrder } = await show(
    { luluDefault: false, hardcoverAvailable: false },
    false,
    'MX',
    { line2: 'A'.repeat(45), postalCode: '', stateRegion: undefined },
  );
  expect(screen.queryByLabelText('payment.recipientEmail')).toBeNull();
  expect(screen.queryByLabelText('payment.taxId')).toBeNull();
  fireEvent.click(place);
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  expect(onPlaceOrder.mock.calls[0][0]).not.toHaveProperty('recipient');
});

it('keeps the proof email with the purchaser and requires deliberate gift recipient details', async () => {
  const { place, onPlaceOrder } = await show(
    { luluDefault: false, hardcoverAvailable: false },
    false,
    'PT',
    { line2: 'Floor 2' },
    true,
  );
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
    target: { value: 'Saved recipient' },
  });
  fireEvent.change(role, { target: { value: 'purchaser' } });
  expect(screen.getByLabelText('payment.recipientName')).toHaveValue('My full name');
  fireEvent.change(role, { target: { value: 'someone_else' } });
  expect(screen.getByLabelText('payment.recipientEmail')).toHaveValue('');
  expect(screen.getByLabelText('payment.recipientName')).toHaveValue('Saved recipient');
  expect(place).toBeDisabled();
  fireEvent.change(screen.getByLabelText('payment.recipientName'), {
    target: { value: 'Gift Recipient' },
  });
  fireEvent.change(screen.getByLabelText('payment.recipientEmail'), {
    target: { value: 'gift@example.org' },
  });
  fireEvent.click(place);
  expect(screen.getByText('Floor 2')).toBeVisible();
  expect(screen.getByText('Portugal')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'buttons.confirm' }));
  expect(onPlaceOrder).toHaveBeenCalledWith(
    expect.objectContaining({
      recipientSource: 'someone_else',
      recipient: {
        name: 'Gift Recipient',
        email: 'gift@example.org',
        phone_number: '',
      },
    }),
  );
});
