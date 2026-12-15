import { render, screen } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { useLocale } from 'next-intl';
import Footer from './Footer';

jest.mock('next/navigation', () => ({ usePathname: jest.fn() }));
jest.mock('next-intl', () => ({
  useLocale: jest.fn(),
  useTranslations: () => (key: string) => key,
}));

const mockUsePathname = jest.mocked(usePathname);
const mockUseLocale = jest.mocked(useLocale);

describe('Footer', () => {
  beforeEach(() => {
    mockUseLocale.mockReturnValue('pt-PT');
  });

  it.each([
    '/pt-PT/stories/read/story-id',
    '/pt-PT/stories/read/story-id/chapter/1',
    '/en-US/p/story-slug',
    '/en-US/p/story-slug/chapter/2/',
  ])('hides the footer on mobile for %s', (pathname) => {
    mockUsePathname.mockReturnValue(pathname);
    render(<Footer />);

    expect(screen.getByRole('contentinfo')).toHaveClass('hidden', 'md:block');
  });

  it.each(['/pt-PT', '/pt-PT/stories/listen/story-id', '/en-US/p/story-slug/listen'])(
    'keeps the footer visible at every width for %s',
    (pathname) => {
      mockUsePathname.mockReturnValue(pathname);
      render(<Footer />);

      expect(screen.getByRole('contentinfo')).not.toHaveClass('hidden');
    },
  );

  it('omits the footer on creation steps', () => {
    mockUsePathname.mockReturnValue('/pt-PT/tell-your-story/step-2');
    render(<Footer />);

    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
  });

  it('only shows social links with Mythoria profile destinations', () => {
    mockUsePathname.mockReturnValue('/pt-PT');
    render(<Footer />);

    expect(screen.getByRole('link', { name: 'Mythoria on Instagram' })).toBeVisible();
    expect(screen.queryByRole('link', { name: /YouTube/ })).not.toBeInTheDocument();
  });

  it.each([
    ['pt-PT', 'pt'],
    ['en-US', 'www'],
    ['es-ES', 'es'],
    ['de-DE', 'de'],
    ['fr-FR', 'fr'],
  ])('links to the Trustpilot profile from the %s footer', (locale, host) => {
    mockUseLocale.mockReturnValue(locale);
    mockUsePathname.mockReturnValue(`/${locale}`);
    render(<Footer />);

    const profile = screen.getByRole('link', { name: 'footerLink (opensNewTab)' });
    expect(profile).toHaveAttribute('href', `https://${host}.trustpilot.com/review/mythoria.pt`);
    expect(profile).toHaveAttribute('target', '_blank');
    expect(profile).toHaveAttribute('rel', 'noopener noreferrer');
  });
});
