import { render, screen } from '@testing-library/react';
import mockMessages from '@/messages/pt-PT/Header.json';
import LanguageSwitcher from './LanguageSwitcher';

jest.mock('next-intl', () => ({
  useLocale: () => 'pt-PT',
  useTranslations:
    () =>
    (key: 'languageSelector', { language }: { language: string }) =>
      mockMessages.Header[key].replace('{language}', language),
}));

jest.mock('next/navigation', () => ({
  usePathname: () => '/pt-PT',
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}));

it('uses full language names for accessibility while keeping the compact visual label', () => {
  render(<LanguageSwitcher />);

  expect(screen.getByRole('button', { name: 'Escolher idioma, português' })).toHaveTextContent(
    'PT',
  );
  expect(screen.getByRole('button', { name: 'Português' })).toHaveAttribute('aria-current', 'true');
});
