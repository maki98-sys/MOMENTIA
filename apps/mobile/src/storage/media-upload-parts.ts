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
