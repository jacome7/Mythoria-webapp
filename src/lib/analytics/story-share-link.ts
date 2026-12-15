import { createHash } from 'node:crypto';
import { z } from 'zod';

export const readerLinkCookie = 'mythoria_reader_link';

export function shareLinkFingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function readerLinkReference(storyId: string, token: string): string {
  return `${storyId}.${shareLinkFingerprint(token)}`;
}

export function parseReaderLinkReference(value?: string) {
  const [storyId, fingerprint, trailing] = (value ?? '').split('.');
  if (
    trailing !== undefined ||
    !z.uuid().safeParse(storyId).success ||
    !/^[a-f0-9]{64}$/.test(fingerprint)
  )
    return undefined;
  return { storyId, fingerprint };
}
