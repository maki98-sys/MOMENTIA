import sharp from 'sharp';

export function buildVariantStorageKey(
  assetId: string,
  variantType: 'thumbnail'|'preview'|'display'|'video_poster',
  jobId: string,
  attempt: number,
  extension = 'webp',
): string {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuid.test(assetId) || !uuid.test(jobId) || !Number.isSafeInteger(attempt) || attempt < 1 ||
      !/^[a-z0-9]{2,5}$/.test(extension)) {
    throw new Error('Invalid media variant attempt identity');
  }
  return `variants/${assetId}/${variantType}-${jobId}-attempt-${attempt}.${extension}`;
}

/** Keep the media extension last so FFmpeg can infer the output container. */
export function buildTemporaryVariantStorageKey(storageKey: string, jobId: string): string {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const extension = storageKey.match(/\.([a-z0-9]{2,5})$/i)?.[1];
  if (!uuid.test(jobId) || !extension) throw new Error('Invalid temporary media variant identity');
  return `${storageKey.slice(0, -(extension.length + 1))}.tmp-${jobId}.${extension}`;
}

export type RenderedImageVariant = {
  size: number;
  width: number;
  height: number;
};

/**
 * Render a normalized WebP derivative. Sharp strips source metadata by default;
 * do not add withMetadata()/keepMetadata(), because originals may contain GPS.
 */
export async function renderImageVariant(
  sourcePath: string,
  targetPath: string,
  width: number,
  maxPixels: number,
): Promise<RenderedImageVariant> {
  if (!Number.isInteger(width) || width < 1 || width > 4096) {
    throw new Error('Image variant width must be between 1 and 4096 pixels');
  }
  if (!Number.isSafeInteger(maxPixels) || maxPixels < 1) {
    throw new Error('Image pixel limit must be a positive safe integer');
  }
  const output = await sharp(sourcePath, {
    failOn: 'error',
    limitInputPixels: maxPixels,
    sequentialRead: true,
  })
    .rotate()
    .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82, effort: 4 })
    .toFile(targetPath);
  if (!output.width || !output.height) {
    throw new Error('Rendered image dimensions could not be determined');
  }
  return { size: output.size, width: output.width, height: output.height };
}
