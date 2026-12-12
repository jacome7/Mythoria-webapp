import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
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
    key === 'payment.confirmOrderDescription' ? `${key} ${values?.count}` : key;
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
};
async function show(
  settings: Settings,
  hardPriceActive: boolean,
  country = 'PT',
  address: Partial<ComponentProps<typeof PaymentStep>['address']> = {},
  showDeliveryRoles = false,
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
    '/api/my-credits': { currentBalance: 100 },
  };
  global.fetch = jest.fn(async (url: string) => {
    if (!(url in payloads)) throw new Error('Unexpected endpoint');
    return { ok: true, json: async () => payloads[url] };
  }) as unknown as typeof fetch;
  function Checkout() {
    const [format, setFormat] =
      useState<ComponentProps<typeof PaymentStep>['selectedPrintingOption']>(null);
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
        onBack={() => {}}
        onPlaceOrder={onPlaceOrder}
        loading={false}
        showDeliveryRoles={showDeliveryRoles}
      />
    );
  }
  await act(async () => {
    render(<Checkout />);
  });
  const place = await screen.findByRole('button', { name: 'buttons.placeOrder' });
  return { onPlaceOrder, place };
}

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
      breakdown: { basePrice: 12, extraChaptersCost: 0, extraCopiesCost: 4, shippingCost: 2 },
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
  fireEvent.change(role, { target: { value: 'someone_else' } });
  expect(screen.getByLabelText('payment.recipientEmail')).toHaveValue('');
  expect(screen.getByLabelText('payment.recipientName')).toHaveValue('');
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
