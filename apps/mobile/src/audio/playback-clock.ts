export type PlaybackClockSnapshot = {
  position_ms: number;
  playback_state: string;
  playback_updated_at?: string | null;
};

/**
 * Estimates the authoritative shared session position from the server snapshot.
 * The result is a clock for a licensed provider adapter; it does not play audio.
 */
export function estimateSynchronizedPositionMs(snapshot: PlaybackClockSnapshot, nowMs = Date.now()): number {
  const position = Number.isFinite(snapshot.position_ms) ? Math.max(0, snapshot.position_ms) : 0;
  if (snapshot.playback_state !== 'playing' || !snapshot.playback_updated_at) return position;
  const updatedAt = Date.parse(snapshot.playback_updated_at);
  if (!Number.isFinite(updatedAt) || updatedAt > nowMs) return position;
  return position + Math.max(0, nowMs - updatedAt);
}
