import { fromByteArray, toByteArray } from 'base64-js';

const MAX_TRACK_BYTES = 512 * 1024 * 1024;
const PREFIX = 'momentia-local-v1:';

export type LocalAudioTrack = { uri: string; name: string; size: number; sha256: string };
export type SharedLocalTrack = { version: 1; name: string; size: number; sha256: string };

export function encodeSharedLocalTrack(track: LocalAudioTrack): string {
  if (!Number.isSafeInteger(track.size) || track.size < 1 || track.size > MAX_TRACK_BYTES
    || !/^[A-Za-z0-9_-]{43}$/.test(track.sha256)) throw new Error('Invalid local audio track fingerprint.');
  const payload: SharedLocalTrack = { version: 1, name: track.name.slice(0, 180), size: track.size, sha256: track.sha256 };
  const encoded = fromByteArray(new TextEncoder().encode(JSON.stringify(payload)))
    .replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  const reference = PREFIX + encoded;
  if (reference.length > 500) throw new Error('La referencia de esta pista es demasiado larga.');
  return reference;
}

export function decodeSharedLocalTrack(reference: string): SharedLocalTrack | null {
  if (!reference.startsWith(PREFIX)) return null;
  try {
    const encoded = reference.slice(PREFIX.length);
    if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
    const base64 = encoded.replaceAll('-', '+').replaceAll('_', '/');
    const bytes = toByteArray(base64 + '='.repeat((4 - base64.length % 4) % 4));
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as SharedLocalTrack;
    if (value.version !== 1 || typeof value.name !== 'string' || !Number.isSafeInteger(value.size)
      || value.size < 1 || value.size > MAX_TRACK_BYTES || !/^[A-Za-z0-9_-]{43}$/.test(value.sha256)) return null;
    return value;
  } catch { return null; }
}

export function matchesSharedLocalTrack(local: LocalAudioTrack | null, reference: string): boolean {
  const shared = decodeSharedLocalTrack(reference);
  return Boolean(local && shared && local.size === shared.size && local.sha256 === shared.sha256);
}
