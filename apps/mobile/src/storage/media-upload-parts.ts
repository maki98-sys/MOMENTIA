export const MOBILE_UPLOAD_PART_BYTES = 4 * 1024 * 1024;

export type ReceivedUploadPart = {
  partNumber: number;
  sizeBytes: number;
  checksumSha256: string;
};

export function getUploadPartCount(sizeBytes: number): number {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    throw new Error('Upload size must be a positive safe integer.');
  }
  return Math.ceil(sizeBytes / MOBILE_UPLOAD_PART_BYTES);
}

export function getUploadPartRange(sizeBytes: number, partNumber: number): { position: number; length: number } {
  const partCount = getUploadPartCount(sizeBytes);
  if (!Number.isInteger(partNumber) || partNumber < 0 || partNumber >= partCount) {
    throw new Error('Upload part number is outside the file range.');
  }
  const position = partNumber * MOBILE_UPLOAD_PART_BYTES;
  return {
    position,
    length: Math.min(MOBILE_UPLOAD_PART_BYTES, sizeBytes - position),
  };
}

export function matchesReceivedUploadPart(
  parts: ReceivedUploadPart[],
  partNumber: number,
  sizeBytes: number,
  checksumSha256: string,
): boolean {
  const existing = parts.find(part => part.partNumber === partNumber);
  if (!existing) return false;
  if (existing.sizeBytes !== sizeBytes || existing.checksumSha256.toLowerCase() !== checksumSha256.toLowerCase()) {
    throw new Error('The server already has different data for this upload part.');
  }
  return true;
}


/**
 * Reject malformed or ambiguous server part manifests before skipping local work.
 * Part numbers are zero-based, matching the mobile upload endpoint contract.
 */
export function validateReceivedUploadParts(
  parts: ReceivedUploadPart[],
  partCount: number,
): void {
  if (!Number.isInteger(partCount) || partCount < 1) {
    throw new Error('Upload part count must be a positive integer.');
  }
  const seen = new Set<number>();
  for (const part of parts) {
    if (!Number.isInteger(part.partNumber) || part.partNumber < 0 || part.partNumber >= partCount) {
      throw new Error('The server returned an upload part outside the expected range.');
    }
    if (seen.has(part.partNumber)) {
      throw new Error('The server returned a duplicate upload part.');
    }
    seen.add(part.partNumber);
    if (!Number.isSafeInteger(part.sizeBytes) || part.sizeBytes < 1) {
      throw new Error('The server returned an invalid upload part size.');
    }
    if (!/^[0-9a-f]{64}$/i.test(part.checksumSha256)) {
      throw new Error('The server returned an invalid upload part checksum.');
    }
  }
}


/** A terminal moderation rejection must never be retried as a successful upload. */
export class MediaUploadRejectedError extends Error {
  constructor() {
    super('El servidor rechazó esta fotografía durante la revisión de seguridad.');
    this.name = 'MediaUploadRejectedError';
  }
}

export class MediaUploadFailedError extends Error {
  constructor() {
    super('El procesamiento de esta fotografía terminó con error.');
    this.name = 'MediaUploadFailedError';
  }
}

/** Prevent rejected/deleted assets and moderation-rejected quarantined assets from syncing. */
export function assertUploadAssetNotRejected(assetStatus: string, moderationScanStatus?: string | null): void {
  if (assetStatus === 'rejected' || assetStatus === 'deleted' || moderationScanStatus === 'rejected') {
    throw new MediaUploadRejectedError();
  }
  if (assetStatus === 'failed') {
    throw new MediaUploadFailedError();
  }
}

/** Only a fully processed asset may move the local draft into SYNCED. */
export function getMediaUploadSyncDecision(assetStatus: string, moderationScanStatus?: string | null): 'READY' | 'PROCESSING' {
  assertUploadAssetNotRejected(assetStatus, moderationScanStatus);
  return assetStatus === 'ready' ? 'READY' : 'PROCESSING';
}
