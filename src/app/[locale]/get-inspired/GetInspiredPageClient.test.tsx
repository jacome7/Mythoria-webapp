import { fireEvent, render, screen, within } from '@testing-library/react';
import messages from '@/messages/pt-PT/GetInspiredPage.json';
import GetInspiredPageClient, { type FeaturedStory } from './GetInspiredPageClient';

jest.mock('next-intl', () => ({
  useLocale: () => 'pt-PT',
  useTranslations:
    () =>
    (key: string, values: Record<string, string | number> = {}) => {
      const text = key.split('.').reduce<unknown>((branch, part) => {
        return (branch as Record<string, unknown>)[part];
      }, messages.GetInspiredPage);
      if (typeof text !== 'string') throw new Error(`Missing message ${key}`);
      return text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
    },
}));

const stories: FeaturedStory[] = [
  { title: 'História da Ana', targetAudience: 'children_3-6', storyLanguage: 'pt-PT' },
  { title: 'História do Bruno', targetAudience: 'children_7-10', storyLanguage: 'pt-PT' },
  { title: 'História da Camila', targetAudience: 'children_11-14', storyLanguage: 'pt-PT' },
  { title: 'História do David', targetAudience: 'children_3-6', storyLanguage: 'en-US' },
].map((story, index) => ({
  ...story,
  storyId: String(index),
  slug: `historia-${index}`,
  author: 'Mythoria',
  createdAt: '2026-12-13',
  featureImageUri: null,
}));

test('keeps the interface language on both links to a foreign-language book', () => {
  render(<GetInspiredPageClient initialStories={stories} />);
  expect(
    screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href') === '/pt-PT/p/historia-3'),
  ).toHaveLength(2);
});

test('selects two audiences and a language, then removes each filter independently', () => {
  render(<GetInspiredPageClient initialStories={stories} />);

  const audienceButton = screen.getByRole('button', { name: 'Público-Alvo' });
  const languageButton = screen.getByRole('button', { name: 'Idioma' });
  expect(audienceButton).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(audienceButton);
  const audience = screen.getByRole('group', { name: 'Público-Alvo' });
  const preschool = within(audience).getByRole('checkbox', { name: 'Pré-escolares (3-6)' });
  const primarySchool = within(audience).getByRole('checkbox', { name: 'Ensino Primário (7-10)' });
  fireEvent.click(preschool);
  fireEvent.click(primarySchool);
  expect(audienceButton).toHaveAttribute('aria-expanded', 'true');
  expect(preschool).toBeChecked();
  expect(primarySchool).toBeChecked();
  expect(screen.getByRole('status')).toHaveTextContent('3 de 4 histórias mostradas');

  fireEvent.click(languageButton);
  expect(audience).toHaveAttribute('hidden');
  expect(languageButton).toHaveAttribute('aria-expanded', 'true');
  const language = screen.getByRole('group', { name: 'Idioma' });
  const portuguese = within(language).getByRole('checkbox', { name: 'Português' });
  fireEvent.click(portuguese);
  expect(screen.getByRole('status')).toHaveTextContent('2 de 4 histórias mostradas');

  fireEvent.click(screen.getByRole('button', { name: 'Remover filtro Pré-escolares (3-6)' }));
  expect(preschool).not.toBeChecked();
  expect(screen.getByRole('status')).toHaveTextContent('1 de 4 histórias mostradas');
  fireEvent.click(screen.getByRole('button', { name: 'Remover filtro Ensino Primário (7-10)' }));
  expect(primarySchool).not.toBeChecked();
  expect(screen.getByRole('status')).toHaveTextContent('3 de 4 histórias mostradas');
  fireEvent.click(screen.getByRole('button', { name: 'Remover filtro Português' }));
  expect(portuguese).not.toBeChecked();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});
