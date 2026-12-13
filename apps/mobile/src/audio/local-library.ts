import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { fromByteArray, toByteArray } from 'base64-js';
import { sha256 } from '@noble/hashes/sha256';

const MAX_TRACK_BYTES = 64 * 1024 * 1024;
const PREFIX = 'momentia-local-v1:';

export type LocalAudioTrack = {
  uri: string;
  name: string;
  size: number;
  sha256: string;
};

export type SharedLocalTrack = {
  version: 1;
  name: string;
  size: number;
  sha256: string;
};

export async function pickLocalAudioTrack(): Promise<LocalAudioTrack | null> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: 'audio/*',
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  const info = await FileSystem.getInfoAsync(asset.uri, { size: true });
  if (!info.exists || typeof info.size !== 'number' || info.size < 1 || info.size > MAX_TRACK_BYTES) {
    throw new Error('El archivo debe ser un audio local de hasta 64 MB.');
  }
  if (asset.mimeType && !asset.mimeType.toLowerCase().startsWith('audio/')) {
    throw new Error('Selecciona un archivo de audio compatible.');
  }
  // Hash the actual bytes so two phones can confirm they selected the same file.
  const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
  const bytes = toByteArray(base64);
  try {
    return {
      uri: asset.uri,
      name: asset.name || 'Audio local',
      size: info.size,
      sha256: fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_'),
    };
  } finally {
    bytes.fill(0);
  }
}

export function encodeSharedLocalTrack(track: LocalAudioTrack): string {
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
  } catch {
    return null;
  }
}

export function matchesSharedLocalTrack(local: LocalAudioTrack | null, reference: string): boolean {
  const shared = decodeSharedLocalTrack(reference);
  return Boolean(local && shared && local.size === shared.size && local.sha256 === shared.sha256);
}
