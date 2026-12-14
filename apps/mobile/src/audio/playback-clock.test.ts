import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateSynchronizedPositionMs } from './playback-clock';

test('advances the shared position from the server timestamp while playing', () => {
  assert.equal(estimateSynchronizedPositionMs({ position_ms: 12_000, playback_state: 'playing', playback_updated_at: '2026-12-13T10:00:00.000Z' }, Date.parse('2026-12-13T10:00:05.500Z')), 17_500);
});

test('keeps the authoritative position while paused', () => {
  assert.equal(estimateSynchronizedPositionMs({ position_ms: 12_000, playback_state: 'paused', playback_updated_at: '2026-12-13T10:00:00.000Z' }, Date.parse('2026-12-13T10:00:05.500Z')), 12_000);
});

test('ignores invalid or future server timestamps', () => {
  assert.equal(estimateSynchronizedPositionMs({ position_ms: 12_000, playback_state: 'playing', playback_updated_at: 'invalid' }, 20_000), 12_000);
  assert.equal(estimateSynchronizedPositionMs({ position_ms: 12_000, playback_state: 'playing', playback_updated_at: '2026-12-13T10:00:10.000Z' }, Date.parse('2026-12-13T10:00:05.000Z')), 12_000);
});


test('ignores general session activity timestamps when estimating playback', () => {
  const snapshot = {
    position_ms: 8_000,
    playback_state: 'playing',
    playback_updated_at: '2026-12-13T10:00:00.000Z',
    updated_at: '2026-12-13T10:00:09.000Z',
  };
  assert.equal(estimateSynchronizedPositionMs(snapshot, Date.parse('2026-12-13T10:00:04.000Z')), 12_000);
});
