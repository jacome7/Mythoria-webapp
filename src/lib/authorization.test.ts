import { ensureStoryIdAccess, AccessDeniedError } from './authorization';
import { storyService } from '@/db/services';
import { db } from '@/db';

jest.mock('@/db', () => ({
  db: {
    select: jest.fn(),
  },
}));

jest.mock('@/db/services', () => ({
  storyService: {
    getStoryById: jest.fn(),
  },
}));

interface MockStory {
  storyId: string;
  authorId: string;
  title: string;
}

describe('ensureStoryIdAccess', () => {
  const mockStory: MockStory = { storyId: 's1', authorId: 'owner', title: 'Tale' };
  let selectMock: jest.Mock;
  let fromMock: jest.Mock;
  let whereMock: jest.Mock;
  let limitMock: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();

    selectMock = db.select as jest.Mock;
    fromMock = jest.fn();
    whereMock = jest.fn();
    limitMock = jest.fn();

    selectMock.mockReturnValue({ from: fromMock });
    fromMock.mockReturnValue({ where: whereMock });
    whereMock.mockReturnValue({ limit: limitMock });
    limitMock.mockResolvedValue([]);
  });

  it.each(['view', 'edit'] as const)('allows the owner to %s', async (permission) => {
    (storyService.getStoryById as jest.Mock).mockResolvedValue(mockStory);

    await expect(ensureStoryIdAccess('s1', 'owner', permission)).resolves.toEqual(
      expect.objectContaining({ storyId: 's1' }),
    );
  });

  it.each(['viewer', 'editor'])('allows a %s to read the story', async (role) => {
    (storyService.getStoryById as jest.Mock).mockResolvedValue(mockStory);
    limitMock.mockResolvedValue([{ role }]);

    await expect(ensureStoryIdAccess('s1', 'other')).resolves.toEqual(
      expect.objectContaining({ storyId: 's1' }),
    );
  });

  it('allows an editor to edit the story', async () => {
    (storyService.getStoryById as jest.Mock).mockResolvedValue(mockStory);
    limitMock.mockResolvedValue([{ role: 'editor' }]);

    await expect(ensureStoryIdAccess('s1', 'other', 'edit')).resolves.toEqual(mockStory);
  });

  it('denies a viewer access to editing', async () => {
    (storyService.getStoryById as jest.Mock).mockResolvedValue(mockStory);
    limitMock.mockResolvedValue([{ role: 'viewer' }]);

    await expect(ensureStoryIdAccess('s1', 'other', 'edit')).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
  });

  it('denies non-owner without collaboration privileges', async () => {
    (storyService.getStoryById as jest.Mock).mockResolvedValue(mockStory);
    limitMock.mockResolvedValue([]);

    await expect(ensureStoryIdAccess('s1', 'other')).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('hides missing story as access denied', async () => {
    (storyService.getStoryById as jest.Mock).mockResolvedValue(undefined);

    await expect(ensureStoryIdAccess('missing', 'someone')).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
  });
});
