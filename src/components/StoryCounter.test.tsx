import { act, render, screen } from '@testing-library/react';
import StoryCounter from './StoryCounter';

jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
jest.mock('./ThemedArtwork', () => ({ __esModule: true, default: () => null }));

const originalFetch = global.fetch;
const mockFetch = jest.fn();

beforeEach(() => {
  mockFetch.mockReset();
  global.fetch = mockFetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

it.each([
  [37, '56'],
  [0, '0'],
  [1, '2'],
  [2, '3'],
])('shows 1.5× the public count %d as %s with the heading', async (count, displayed) => {
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ count }) });

  render(
    <StoryCounter>
      <h2>Books from our community</h2>
    </StoryCounter>,
  );

  expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  expect(await screen.findByText(displayed)).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Books from our community' })).toBeInTheDocument();
  expect(mockFetch).toHaveBeenCalledWith('/api/stories?action=count', {
    signal: expect.anything(),
  });
});

it('hides the count and heading when a refresh fails', async () => {
  jest.useFakeTimers();
  mockFetch
    .mockResolvedValueOnce({ ok: true, json: async () => ({ count: 37 }) })
    .mockRejectedValueOnce(new Error('offline'));

  await act(async () => {
    render(
      <StoryCounter>
        <h2>Books from our community</h2>
      </StoryCounter>,
    );
  });
  expect(screen.getByText('56')).toBeInTheDocument();

  await act(async () => {
    jest.advanceTimersByTime(150_000);
  });
  expect(screen.queryByText('56')).not.toBeInTheDocument();
  expect(screen.queryByRole('heading')).not.toBeInTheDocument();
});

it.each([-1, 0.5, '37', undefined])('omits an invalid public count %p', async (count) => {
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ count }) });

  await act(async () => {
    render(<StoryCounter>Books from our community</StoryCounter>);
  });

  expect(screen.queryByText('Books from our community')).not.toBeInTheDocument();
});

it.each([5, null])('preserves the profile count %p without fetching the public total', (count) => {
  render(<StoryCounter count={count} description="Your books" />);

  expect(screen.getByText(count === null ? 'notAvailable' : String(count))).toBeInTheDocument();
  expect(screen.getByText('Your books')).toBeInTheDocument();
  expect(mockFetch).not.toHaveBeenCalled();
});
