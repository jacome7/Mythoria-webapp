import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import TranslateFullStoryModal from './TranslateFullStoryModal';
import { createTranslateJob } from '@/utils/async-job-api';

const mockPurchase = jest.fn();
let mockPacks = 0;
jest.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, {
    raw: () => [
      { value: 'pt-PT', label: 'Português' },
      { value: 'en-US', label: 'English' },
    ],
  });
  return { useTranslations: () => t };
});
jest.mock('@/i18n/routing', () => ({ Link: 'a' }));
jest.mock('./JobProgressModal', () => () => null);
jest.mock('@/utils/async-job-api', () => ({ createTranslateJob: jest.fn() }));
jest.mock('./direct-payments/DirectPaymentsProvider', () => ({ useDirectPayments: () => true }));
jest.mock('./direct-payments/CheckoutActionLabel', () => ({ CheckoutActionLabel: () => 'pay' }));
jest.mock('./direct-payments/DirectEditPrice', () => ({
  DirectEditPrice: () => null,
  useEditPurchase: () => ({
    ready: true,
    checkout: { busy: false, purchase: mockPurchase },
    packs: mockPacks,
    refresh: jest.fn(),
  }),
}));

const original = global.fetch;
const props = {
  isOpen: true,
  storyId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  currentLanguage: 'pt-PT',
  onClose: jest.fn(),
  onRedirectToRead: jest.fn(),
};
const ok = (data: unknown) => ({ ok: true, json: async () => data });
const select = () => fireEvent.change(screen.getByRole('combobox'), { target: { value: 'en-US' } });
beforeEach(() => {
  jest.clearAllMocks();
  mockPacks = 0;
  global.fetch = jest.fn().mockResolvedValue(ok({ success: true, chapterCount: 2 }));
  jest
    .mocked(createTranslateJob)
    .mockResolvedValue({ success: true, jobId: 'job', estimatedDuration: 30, message: 'queued' });
});
afterEach(() => {
  global.fetch = original;
});

it('requires a target, defaults to a copy and forgets replacement when reopened', async () => {
  const { rerender } = render(<TranslateFullStoryModal {...props} />);
  await screen.findByText('chapterCost');
  expect(screen.getByRole('button', { name: 'translate' })).toBeDisabled();
  select();
  fireEvent.click(screen.getByLabelText('replaceLabel'));
  expect(screen.getByText('duplicateOff')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'replaceAction' })).toBeEnabled();
  rerender(<TranslateFullStoryModal {...props} isOpen={false} />);
  rerender(<TranslateFullStoryModal {...props} />);
  await screen.findByText('chapterCost');
  expect(screen.getByLabelText('duplicateLabel')).toBeChecked();
  expect(screen.getByRole('combobox')).toHaveValue('');
});
it('does not dispatch against the original if duplication fails', async () => {
  render(<TranslateFullStoryModal {...props} />);
  await screen.findByText('chapterCost');
  select();
  fireEvent.click(screen.getByRole('button', { name: 'translate' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('errors.unableToStart');
  expect(createTranslateJob).not.toHaveBeenCalled();
});
it('uses the original only on explicit replacement', async () => {
  render(<TranslateFullStoryModal {...props} />);
  await screen.findByText('chapterCost');
  select();
  fireEvent.click(screen.getByLabelText('replaceLabel'));
  fireEvent.click(screen.getByRole('button', { name: 'replaceAction' }));
  await waitFor(() =>
    expect(createTranslateJob).toHaveBeenCalledWith({
      storyId: props.storyId,
      targetLocale: 'en-US',
    }),
  );
  expect(global.fetch).toHaveBeenCalledTimes(1);
});
it('passes the default copy choice to checkout before attempting translation', async () => {
  mockPacks = 1;
  render(<TranslateFullStoryModal {...props} />);
  await screen.findByText('chapterCost');
  select();
  fireEvent.click(screen.getByRole('button', { name: 'pay' }));
  expect(mockPurchase).toHaveBeenCalledWith({
    kind: 'translate',
    duplicate: true,
    storyId: props.storyId,
    body: { targetLocale: 'en-US' },
  });
  expect(createTranslateJob).not.toHaveBeenCalled();
});

it('reuses the verified copy when retrying the same translation after a launch failure', async () => {
  const storyId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  render(<TranslateFullStoryModal {...props} />);
  await screen.findByText('chapterCost');
  select();
  global.fetch = jest.fn().mockResolvedValue(ok({ success: true, story: { storyId } }));
  jest.mocked(createTranslateJob).mockRejectedValueOnce(new Error('failed'));
  fireEvent.click(screen.getByRole('button', { name: 'translate' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'translate' }));
  await waitFor(() => expect(createTranslateJob).toHaveBeenCalledTimes(2));
  expect(createTranslateJob).toHaveBeenLastCalledWith({ storyId, targetLocale: 'en-US' });
  expect(global.fetch).toHaveBeenCalledTimes(1);
});
