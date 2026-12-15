import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import FaqComponent from './FaqComponent';

jest.mock('next-intl', () => ({
  useLocale: () => 'de-DE',
  useTranslations: () => (key: string) => key,
}));

it('finds the migration answer with an older search term, excluding the unrelated history link', async () => {
  const originalFetch = global.fetch;
  const answer = 'Was ist mit meinem alten Guthaben passiert?';
  const invoice = 'Wo ist meine Rechnung?';
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      sections: [
        {
          id: 'billing',
          sectionKey: 'billing',
          defaultLabel: 'Guthaben und Zahlungen',
          entries: [
            {
              id: 'migration',
              faqKey: 'credits-why-credits',
              title: answer,
              contentHtml: '<p>Antwort</p>',
              contentMdx: 'Dein früheres Guthaben wurde in Euro umgerechnet.',
            },
            {
              id: 'invoice',
              faqKey: 'view-purchase-history-and-receipts',
              title: invoice,
              contentHtml: '<p>Zahlungsverlauf</p>',
              contentMdx: '[Zahlungsverlauf](/de-DE/credits-and-payments)',
            },
          ],
        },
      ],
    }),
  });
  try {
    render(
      <FaqComponent
        allSectionsLabel="Alle"
        searchPlaceholder="Suchen"
        noResultsMessage="Keine Ergebnisse"
        loadingMessage="Lädt"
        errorMessage="Fehler"
        showAllEntries
      />,
    );
    expect(await screen.findByText(invoice)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Suchen'), { target: { value: 'Credits' } });
    await waitFor(() => expect(screen.queryByText(invoice)).toBeNull());
    expect(screen.getByText(answer)).toBeInTheDocument();
  } finally {
    global.fetch = originalFetch;
  }
});
