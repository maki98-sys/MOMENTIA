import { describe, expect, it } from 'vitest';
import { decodeSharedLocalTrack, encodeSharedLocalTrack, matchesSharedLocalTrack, type LocalAudioTrack } from './local-library';

const track: LocalAudioTrack = {
  uri: 'file:///private/song.mp3',
  name: 'Mi canción.mp3',
  size: 12345,
  sha256: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO12345678',
};

describe('local Social Audio track references', () => {
  it('shares metadata and content hash without exposing a device file URI', () => {
    const reference = encodeSharedLocalTrack(track);
    expect(reference).not.toContain('file://');
    expect(decodeSharedLocalTrack(reference)).toEqual({
      version: 1, name: track.name, size: track.size, sha256: track.sha256,
    });
  });

  it('matches the same local audio bytes on another device', () => {
    const reference = encodeSharedLocalTrack(track);
    expect(matchesSharedLocalTrack({ ...track, uri: 'content://different-device-uri' }, reference)).toBe(true);
    expect(matchesSharedLocalTrack({ ...track, sha256: 'differenthashdifferenthashdifferenthash123456' }, reference)).toBe(false);
  });

  it('rejects provider URLs and malformed local references', () => {
    expect(decodeSharedLocalTrack('https://spotify.example/track')).toBeNull();
    expect(decodeSharedLocalTrack('momentia-local-v1:%%%')).toBeNull();
  });
});
