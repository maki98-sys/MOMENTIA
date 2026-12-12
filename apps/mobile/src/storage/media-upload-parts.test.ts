import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getUploadPartCount,
  getUploadPartRange,
  matchesReceivedUploadPart,
  MOBILE_UPLOAD_PART_BYTES,
} from './media-upload-parts';

test('plans a large upload as bounded 4 MiB parts', () => {
  const size = MOBILE_UPLOAD_PART_BYTES * 2 + 123;
  assert.equal(getUploadPartCount(size), 3);
  assert.deepEqual(getUploadPartRange(size, 0), { position: 0, length: MOBILE_UPLOAD_PART_BYTES });
  assert.deepEqual(getUploadPartRange(size, 1), { position: MOBILE_UPLOAD_PART_BYTES, length: MOBILE_UPLOAD_PART_BYTES });
  assert.deepEqual(getUploadPartRange(size, 2), { position: MOBILE_UPLOAD_PART_BYTES * 2, length: 123 });
});

test('rejects invalid sizes and out-of-range part numbers', () => {
  assert.throws(() => getUploadPartCount(0));
  assert.throws(() => getUploadPartCount(Number.NaN));
  assert.throws(() => getUploadPartRange(10, -1));
  assert.throws(() => getUploadPartRange(10, 1));
});

test('recognizes a previously received part only when size and checksum match', () => {
  const received = [{ partNumber: 1, sizeBytes: 12, checksumSha256: 'a'.repeat(64) }];
  assert.equal(matchesReceivedUploadPart(received, 1, 12, 'A'.repeat(64)), true);
  assert.equal(matchesReceivedUploadPart(received, 0, 12, 'a'.repeat(64)), false);
  assert.throws(() => matchesReceivedUploadPart(received, 1, 11, 'a'.repeat(64)));
  assert.throws(() => matchesReceivedUploadPart(received, 1, 12, 'b'.repeat(64)));
});


test('rejects malformed received-part manifests before resuming an upload', async () => {
  const { validateReceivedUploadParts } = await import('./media-upload-parts');
  const valid = { partNumber: 0, sizeBytes: 12, checksumSha256: 'a'.repeat(64) };
  assert.doesNotThrow(() => validateReceivedUploadParts([valid], 2));
  assert.throws(() => validateReceivedUploadParts([{ ...valid, partNumber: 2 }], 2));
  assert.throws(() => validateReceivedUploadParts([valid, valid], 2));
  assert.throws(() => validateReceivedUploadParts([{ ...valid, sizeBytes: 0 }], 2));
  assert.throws(() => validateReceivedUploadParts([{ ...valid, checksumSha256: 'not-a-hash' }], 2));
  assert.throws(() => validateReceivedUploadParts([], 0));
});


test('does not treat rejected or deleted media assets as successful uploads', async () => {
  const { assertUploadAssetNotRejected } = await import('./media-upload-parts');
  assert.doesNotThrow(() => assertUploadAssetNotRejected('pending'));
  assert.doesNotThrow(() => assertUploadAssetNotRejected('quarantined'));
  assert.doesNotThrow(() => assertUploadAssetNotRejected('ready'));
  assert.throws(() => assertUploadAssetNotRejected('rejected'), /rechazó esta fotografía/);
  assert.throws(() => assertUploadAssetNotRejected('deleted'), /rechazó esta fotografía/);
  assert.throws(() => assertUploadAssetNotRejected('quarantined', 'rejected'), /rechazó esta fotografía/);
  assert.throws(() => assertUploadAssetNotRejected('failed'), /terminó con error/);
  assert.doesNotThrow(() => assertUploadAssetNotRejected('quarantined', 'pending'));
  assert.doesNotThrow(() => assertUploadAssetNotRejected('ready', 'clean'));
});


test('marks a mobile upload synced only after moderation and processing reach ready', async () => {
  const { getMediaUploadSyncDecision } = await import('./media-upload-parts');
  assert.equal(getMediaUploadSyncDecision('quarantined', 'pending'), 'PROCESSING');
  assert.equal(getMediaUploadSyncDecision('processing', 'clean'), 'PROCESSING');
  assert.equal(getMediaUploadSyncDecision('ready', 'clean'), 'READY');
  assert.throws(() => getMediaUploadSyncDecision('quarantined', 'rejected'), /rechazó esta fotografía/);
  assert.throws(() => getMediaUploadSyncDecision('failed'), /terminó con error/);
});
