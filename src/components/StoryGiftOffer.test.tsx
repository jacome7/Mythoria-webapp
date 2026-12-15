import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import messages from '@/messages/pt-PT/HomePage.json';
import ChristmasDeliveryNotice from './ChristmasDeliveryNotice';
import StoryGiftOffer from './StoryGiftOffer';

jest.mock('next-intl', () => ({
  useLocale: () => 'pt-PT',
  useTranslations: () => (key: string, values?: { price: string }) => {
    const copy = messages.HomePage.christmasGifts;
    const value = key === 'printed.body' ? copy.printed.body : copy[key as keyof typeof copy];
    return typeof value === 'string' ? value.replace('{price}', values?.price ?? '') : key;
  },
}));
jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ src }: ComponentProps<'img'>) => <span data-testid="image" data-src={src} />,
}));
jest.mock('@/lib/analytics/checkout-client', () => ({}));

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-19T23:59:59Z'));
});
afterEach(() => {
  jest.useRealTimers();
});

it('switches an open checkout at midnight and expires the offer', () => {
  render(<ChristmasDeliveryNotice address={{ country: 'PT', postalCode: '1000-001' }} />);
  expect(screen.getByRole('status')).toHaveTextContent('23h59 de 19/12');
  act(() => jest.advanceTimersByTime(1000));
  expect(screen.getByRole('status')).toHaveTextContent('audiolivro');
  expect(screen.getByRole('status')).not.toHaveTextContent('24/12');
  act(() => jest.advanceTimersByTime(6 * 86400000));
  expect(screen.queryByRole('status')).toBeNull();
});

it.each([
  ['PT', '9000-001'],
  ['PT', '9500-001'],
  ['ES', '28014'],
])('omits the mainland promise for %s %s', (country, postalCode) => {
  render(<ChristmasDeliveryNotice address={{ country, postalCode }} />);
  expect(screen.getByRole('status')).toHaveTextContent('Não há garantia');
  expect(screen.getByRole('status')).not.toHaveTextContent('24/12');
});

it('offers the current cover and sample at the one-copy price including extra chapters', () => {
  const onPrint = jest.fn();
  render(
    <StoryGiftOffer
      cover="/cover.jpg"
      chapterCount={6}
      chapters={[{ imageUri: '/art.png', imageThumbnailUri: '/sample.png' }]}
      onPrint={onPrint}
    />,
  );
  const pictures = screen.getAllByTestId('image');
  expect(pictures[0]).toHaveAttribute('data-src', '/cover.jpg');
  expect(pictures[1]).toHaveAttribute('data-src', '/sample.png');
  expect(screen.getByText('softcover')).toBeInTheDocument();
  expect(screen.getByText(/29,00/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Oferecer este livro' }));
  expect(onPrint).toHaveBeenCalledTimes(1);
});

it('uses the square price and secured premium art for the premium edition', () => {
  render(
    <StoryGiftOffer
      chapterCount={0}
      chapters={[]}
      onPrint={jest.fn()}
      premiumBook={{
        locale: 'pt-PT',
        title: 'Mar',
        synopsis: '',
        front: '/front',
        back: '/back',
        pages: [{ number: 4, kind: 'spread', text: '', previewImage: '/page' }],
      }}
    />,
  );
  const pictures = screen.getAllByTestId('image');
  expect(pictures[0]).toHaveAttribute('data-src', '/front');
  expect(pictures[1]).toHaveAttribute('data-src', '/page');
  expect(screen.getByText('square')).toBeInTheDocument();
  expect(screen.getByText(/39,00/)).toBeInTheDocument();
});
