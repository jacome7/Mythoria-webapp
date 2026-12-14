import { fireEvent, render, screen } from '@testing-library/react';
import { AudioChapterList } from './AudioChapterList';
import pt from '@/messages/pt-PT/PublicStoryPage.json';

jest.mock('next-intl', () => ({
  useTranslations: () => (key: string) =>
    key
      .split('.')
      .reduce<unknown>(
        (current, part) => (current as Record<string, unknown>)[part],
        pt.PublicStoryPage,
      ),
}));

test('names the playback controls and passes a numeric speed to the player', () => {
  const changeSpeed = jest.fn();
  render(
    <AudioChapterList
      chapters={[{ chapterTitle: 'Uma aventura', duration: 120, audioUri: 'local.mp3' }]}
      currentlyPlaying={0}
      audioProgress={{ 0: 25 }}
      audioDurations={{ 0: 120 }}
      audioLoading={{}}
      playbackSpeed={1}
      setPlaybackSpeed={changeSpeed}
      getAudioElement={jest.fn()}
      playAudio={jest.fn()}
      pauseAudio={jest.fn()}
      stopAudio={jest.fn()}
      downloadAudio={jest.fn()}
      seekAudio={jest.fn()}
      skipForward={jest.fn()}
      skipBackward={jest.fn()}
    />,
  );
  expect(screen.getByRole('slider', { name: 'Uma aventura' })).toHaveValue('30');
  fireEvent.change(screen.getByRole('combobox', { name: 'Velocidade' }), {
    target: { value: '1.2' },
  });
  expect(changeSpeed).toHaveBeenCalledWith(1.2);
});
