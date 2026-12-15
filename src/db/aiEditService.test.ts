jest.mock('@/db', () => ({ db: { insert: jest.fn() } }));
import { aiEditService } from '@/db/services';
import { db } from '@/db';
import { aiEdits } from '@/db/schema';

describe('aiEditService.recordSuccessfulEdit', () => {
  it('records a late edit without a ledger write', async () => {
    const values = jest.fn().mockResolvedValue([]);
    (db.insert as jest.Mock).mockReturnValue({ values });

    await aiEditService.recordSuccessfulEdit('author', 'story', 'textEdit');

    expect(db.insert).toHaveBeenCalledTimes(1);
    expect(db.insert).toHaveBeenCalledWith(aiEdits);
    expect(values).toHaveBeenCalledWith({
      authorId: 'author',
      storyId: 'story',
      action: 'textEdit',
      metadata: undefined,
    });
  });
});
