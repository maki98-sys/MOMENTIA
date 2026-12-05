import assert from 'node:assert/strict';
import test from 'node:test';
import { getSelectedCaptureAssets, MAX_LIBRARY_PHOTO_SELECTION } from './media-selection';

test('camera capture accepts only the single captured image', () => {
  assert.deepEqual(getSelectedCaptureAssets('camera', ['camera-1', 'camera-2']), ['camera-1']);
});

test('library selection supports a bounded batch of up to twenty images', () => {
  const assets = Array.from({ length: 25 }, (_, index) => `photo-${index + 1}`);
  const selected = getSelectedCaptureAssets('library', assets);
  assert.equal(selected.length, MAX_LIBRARY_PHOTO_SELECTION);
  assert.deepEqual(selected[0], 'photo-1');
  assert.deepEqual(selected.at(-1), 'photo-20');
});

test('empty selections remain empty and the source array is not mutated', () => {
  const assets = ['photo-1', 'photo-2'];
  assert.deepEqual(getSelectedCaptureAssets('library', []), []);
  assert.deepEqual(getSelectedCaptureAssets('library', assets), assets);
  assert.deepEqual(assets, ['photo-1', 'photo-2']);
});
