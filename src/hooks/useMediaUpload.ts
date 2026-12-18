'use client';

import { storyInputMaxBytes, StoryInputTooLarge } from '@/lib/story-input-size';
import { isMediaAnalysisCode, MediaAnalysisError } from '@/lib/media-analysis-errors';
import type { ImageMetadataSummary } from '@/hooks/useStep2Session';

// Only retry rejected raster images. Leave working formats and audio untouched.
async function asJpeg(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  } finally {
    bitmap.close();
  }
}

interface UploadResult {
  objectPath: string;
  publicUrl: string;
}

export function useMediaUpload() {
  /** Upload an input image/audio to GCS (author-scoped). Returns its object path. */
  const uploadInput = async (
    kind: 'image' | 'audio',
    file: File,
    assetId = crypto.randomUUID(),
  ): Promise<UploadResult> => {
    const contentType = file.type || (kind === 'image' ? 'image/jpeg' : 'audio/wav');
    if (file.size > storyInputMaxBytes) throw new StoryInputTooLarge();
    const send = (body: Blob, contentType: string) =>
      fetch('/api/media/input-upload', {
        method: 'POST',
        headers: {
          'Content-Type': contentType,
          'x-media-kind': kind,
          'x-request-id': crypto.randomUUID(),
          'x-media-id': assetId,
        },
        body,
      });
    let resp = await send(file, contentType);
    if (resp.status === 400 && kind === 'image') {
      const failure = await resp
        .clone()
        .json()
        .catch(() => null);
      if (failure?.code === 'image_decode_failed' || failure?.code === 'invalid_mime') {
        const jpeg = await asJpeg(file).catch(() => null);
        if (!jpeg?.size || jpeg.size > storyInputMaxBytes) throw new Error('invalid_image');
        resp = await send(jpeg, 'image/jpeg');
        if (resp.status === 400) throw new Error('invalid_image');
      }
    }
    if (resp.status === 413) throw new StoryInputTooLarge();
    const data = await resp.json();
    if (!resp.ok || !data?.objectPath) {
      throw new Error(data?.error || `${kind} upload failed (${resp.status})`);
    }
    return { objectPath: data.objectPath, publicUrl: data.publicUrl };
  };

  /** Analyse a previously-uploaded image; returns its extracted metadata. */
  const analyzeImage = async (
    objectPath: string,
    locale?: string,
    assetId = crypto.randomUUID(),
  ): Promise<ImageMetadataSummary> => {
    const resp = await fetch('/api/media/analyze-image', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-request-id': crypto.randomUUID(),
        'x-media-id': assetId,
      },
      body: JSON.stringify({ objectPath, locale }),
    });
    if (resp.status === 413) throw new StoryInputTooLarge();
    const data = await resp.json();
    if (!resp.ok || !data?.metadata) {
      throw new MediaAnalysisError(isMediaAnalysisCode(data?.code) ? data.code : 'analysis_failed');
    }
    return data.metadata as ImageMetadataSummary;
  };

  return { uploadInput, analyzeImage };
}

export type { UploadResult };
