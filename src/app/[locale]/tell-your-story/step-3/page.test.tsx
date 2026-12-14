import { act, fireEvent, render, screen } from '@testing-library/react';
import Step3Page from './page';

const mockRouter = { push: jest.fn() };
const mockSearchParams = new URLSearchParams();
const mockTranslate = (key: string) => key;
const mockFetch = jest.fn();
const mockSetStep3Data = jest.fn();
let mockContinue: () => Promise<void>;

jest.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isSignedIn: true }),
  Show: ({ when, children }: { when: string; children: React.ReactNode }) =>
    when === 'signed-in' ? children : null,
  RedirectToSignIn: () => null,
}));
jest.mock('next-intl', () => ({ useTranslations: () => mockTranslate }));
jest.mock('next/navigation', () => ({ useSearchParams: () => mockSearchParams }));
jest.mock('@/i18n/routing', () => ({ useRouter: () => mockRouter }));
jest.mock('@/hooks/useStorySessionGuard', () => ({ useStorySessionGuard: () => 'draft-id' }));
jest.mock('@/lib/analytics', () => ({
  trackStoryCreation: { stepViewed: jest.fn(), stepCompleted: jest.fn() },
}));
jest.mock('@/lib/story-session', () => ({
  isEditMode: () => false,
  setStep3Data: (...args: unknown[]) => mockSetStep3Data(...args),
}));
jest.mock('@/components/ProgressIndicator', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/StepNavigation', () => ({
  __esModule: true,
  default: ({ nextDisabled, onNext }: { nextDisabled: boolean; onNext: () => Promise<void> }) => {
    mockContinue = onNext;
    return (
      <button disabled={nextDisabled} onClick={onNext}>
        Continue
      </button>
    );
  },
}));
jest.mock('@/components/CharacterCard', () => ({
  __esModule: true,
  default: ({ character }: { character: { name: string } }) => <p>{character.name}</p>,
}));
jest.mock('../step-2/CharacterSelection', () => ({ __esModule: true, default: () => null }));

const originalFetch = global.fetch;

beforeEach(() => {
  mockFetch.mockReset();
  mockSetStep3Data.mockClear();
  mockRouter.push.mockClear();
  global.fetch = mockFetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

it.each([true, false])(
  'waits for the character list before showing the result (has characters: %s)',
  async (hasCharacters) => {
    const characters = hasCharacters
      ? [{ character: { characterId: 'leonor', name: 'Leonor' }, role: 'protagonist' }]
      : [];
    let resolveCharacters!: (response: { ok: true; json: () => Promise<unknown> }) => void;
    mockFetch.mockImplementation((url: string) => {
      if (url.endsWith('/characters')) {
        return new Promise((resolve) => {
          resolveCharacters = resolve;
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({ characters: [] }) });
    });

    render(<Step3Page />);

    expect(await screen.findByRole('status')).toHaveTextContent('loadingCharacters');
    expect(screen.queryByText('emptyCharacters')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'createNew' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();

    await act(async () => resolveCharacters({ ok: true, json: async () => ({ characters }) }));

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    if (hasCharacters) {
      expect(screen.getByText('Leonor')).toBeInTheDocument();
      expect(screen.queryByText('emptyCharacters')).not.toBeInTheDocument();
    } else {
      expect(screen.getByText('emptyCharacters')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'createNew' })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  },
);

it('keeps continuation blocked after a load error and retries the linked characters inline', async () => {
  const character = { characterId: 'leonor', name: 'Leonor' };
  const loadLinkedCharacters = jest
    .fn()
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ characters: [{ character, role: 'protagonist' }] }),
    });
  mockFetch.mockImplementation((url: string) =>
    url.endsWith('/characters')
      ? loadLinkedCharacters()
      : Promise.resolve({ ok: true, json: async () => ({ characters: [] }) }),
  );
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    render(<Step3Page />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'alerts.failedToLoadStoryCharacters',
    );
    expect(screen.queryByText('emptyCharacters')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await act(async () => mockContinue());
    expect(mockSetStep3Data).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'tryAgain' }));
    expect(await screen.findByText('Leonor')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(loadLinkedCharacters).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(mockSetStep3Data).toHaveBeenCalledWith({
      characters: [{ ...character, role: 'protagonist' }],
    });
    expect(mockRouter.push).toHaveBeenCalledWith('/tell-your-story/step-4');
  } finally {
    log.mockRestore();
  }
});
