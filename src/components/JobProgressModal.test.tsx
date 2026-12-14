import { fireEvent, render, screen } from '@testing-library/react';
import messages from '@/messages/pt-PT/JobProgressModal.json';
import JobProgressModal from './JobProgressModal';

jest.mock('next-intl', () => ({
  useTranslations: () => (key: string) => {
    const translations: Record<string, string> = {
      'status.failed': messages.JobProgressModal.status.failed,
      failureDetails: messages.JobProgressModal.failureDetails,
      closeButton: messages.JobProgressModal.closeButton,
    };
    return translations[key] ?? key;
  },
}));

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

it.each([
  { failure: 'the stable error code', errorCode: 'edit_failed', error: 'Provider details' },
  { failure: 'the legacy fallback message', error: 'Edit failed' },
  { failure: 'an empty error' },
])('shows one localized terminal message for $failure', async ({ error, errorCode }) => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      success: true,
      job: { id: 'translation-job', status: 'failed', progress: 0, error, errorCode },
    }),
  });
  const onError = jest.fn();
  const onClose = jest.fn();

  render(
    <JobProgressModal
      isOpen
      jobId="translation-job"
      jobType="text_edit"
      onError={onError}
      onClose={onClose}
    />,
  );

  const detail = messages.JobProgressModal.failureDetails;
  expect(await screen.findByRole('alert')).toHaveTextContent(detail);
  expect(screen.getAllByText(detail)).toHaveLength(1);
  expect(screen.getByRole('heading', { name: 'Falha no pedido' })).toBeVisible();
  expect(screen.queryByText('Edit failed')).not.toBeInTheDocument();
  expect(screen.queryByText('0%')).not.toBeInTheDocument();
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith(detail);
  fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
