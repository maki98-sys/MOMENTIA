import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { fromByteArray, toByteArray } from 'base64-js';
import { sha256 } from '@noble/hashes/sha256';
import type { LocalAudioTrack } from './local-track-reference';
export { decodeSharedLocalTrack, encodeSharedLocalTrack, matchesSharedLocalTrack } from './local-track-reference';
export type { LocalAudioTrack, SharedLocalTrack } from './local-track-reference';

const MAX_TRACK_BYTES = 64 * 1024 * 1024;

export async function pickLocalAudioTrack(): Promise<LocalAudioTrack | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true, multiple: false });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  const info = await FileSystem.getInfoAsync(asset.uri, { size: true });
  if (!info.exists || typeof info.size !== 'number' || info.size < 1 || info.size > MAX_TRACK_BYTES) {
    throw new Error('El archivo debe ser un audio local de hasta 64 MB.');
  }
  if (asset.mimeType && !asset.mimeType.toLowerCase().startsWith('audio/')) throw new Error('Selecciona un archivo de audio compatible.');
  const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
  const bytes = toByteArray(base64);
  try {
    return {
      uri: asset.uri, name: asset.name || 'Audio local', size: info.size,
      sha256: fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_'),
    };
  } finally { bytes.fill(0); }
}
