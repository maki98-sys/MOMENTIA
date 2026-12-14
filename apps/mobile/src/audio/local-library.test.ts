import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeSharedLocalTrack, encodeSharedLocalTrack, matchesSharedLocalTrack, type LocalAudioTrack } from './local-track-reference';

const track: LocalAudioTrack = {
  uri: 'file:///private/song.mp3',
  name: 'Mi canción.mp3',
  size: 12345,
  sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
};

test('shares metadata and content hash without exposing a device file URI', () => {
  const reference = encodeSharedLocalTrack(track);
  assert.equal(reference.includes('file://'), false);
  assert.deepEqual(decodeSharedLocalTrack(reference), {
    version: 1, name: track.name, size: track.size, sha256: track.sha256,
  });
});

test('matches the same local audio bytes on another device', () => {
  const reference = encodeSharedLocalTrack(track);
  assert.equal(matchesSharedLocalTrack({ ...track, uri: 'content://different-device-uri' }, reference), true);
  assert.equal(matchesSharedLocalTrack({ ...track, sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }, reference), false);
});

test('rejects provider URLs and malformed local references', () => {
  assert.equal(decodeSharedLocalTrack('https://spotify.example/track'), null);
  assert.equal(decodeSharedLocalTrack('momentia-local-v1:%%%'), null);
});

test('rejects local tracks above the shared 64 MB device playback limit', () => {
  assert.throws(() => encodeSharedLocalTrack({
    ...track, size: 64 * 1024 * 1024 + 1,
  }), /fingerprint/);
});
