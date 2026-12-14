import { render, screen } from '@testing-library/react';
import WritingPersonaForm from './WritingPersonaForm';

jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

it('associates the persona fields and techniques group with their visible help', () => {
  render(<WritingPersonaForm includeName submitLabel="Save" onSubmit={jest.fn()} />);
  for (const [role, field] of [
    ['textbox', 'name'],
    ['combobox', 'pov'],
    ['group', 'techniques'],
    ['textbox', 'specialRequirements'],
  ]) {
    const control = screen.getByRole(role, { name: new RegExp(`^${field}.label`) });
    expect(control.getAttribute('aria-describedby')).toBe(screen.getByText(`${field}.help`).id);
  }
});
