/** @jest-environment node */
import { useMediaUpload } from './useMediaUpload';

it('retries a rejected image once as a scaled JPEG with the same asset id', async () => {
  const close = jest.fn();
  const drawImage = jest.fn();
  const jpeg = new Blob(['jpeg'], { type: 'image/jpeg' });
  const canvas = {
    getContext: () => ({ drawImage, fillRect: jest.fn() }),
    toBlob: (done: (value: Blob) => void) => done(jpeg),
  };
  const fetchMock = jest
    .fn()
    .mockResolvedValueOnce(Response.json({ code: 'image_decode_failed' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ objectPath: 'stored' }));
  Object.assign(globalThis, {
    fetch: fetchMock,
    createImageBitmap: async () => ({ width: 4096, height: 2048, close }),
    document: { createElement: () => canvas },
  });
  const id = crypto.randomUUID();
  const { uploadInput } = useMediaUpload();
  await expect(
    uploadInput('image', new File(['test'], 'photo.heic', { type: 'image/heic' }), id),
  ).resolves.toMatchObject({ objectPath: 'stored' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1][1]).toMatchObject({
    body: jpeg,
    headers: { 'Content-Type': 'image/jpeg', 'x-media-id': id },
  });
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2048, 1024);
  expect(close).toHaveBeenCalled();
});
