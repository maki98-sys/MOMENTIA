import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { fromByteArray, toByteArray } from 'base64-js';
import { sha256 } from '@noble/hashes/sha256';
import type { LocalAudioTrack } from './local-track-reference';
export { decodeSharedLocalTrack, encodeSharedLocalTrack, matchesSharedLocalTrack } from './local-track-reference';
export type { LocalAudioTrack, SharedLocalTrack } from './local-track-reference';

const MAX_TRACK_BYTES = 512 * 1024 * 1024;
const HASH_CHUNK_BYTES = 4 * 1024 * 1024;

export async function pickLocalAudioTrack(): Promise<LocalAudioTrack | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true, multiple: false });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  const info = await FileSystem.getInfoAsync(asset.uri);
  if (!info.exists || typeof info.size !== 'number' || info.size < 1 || info.size > MAX_TRACK_BYTES) {
    throw new Error('El archivo debe ser un audio local de hasta 512 MB.');
  }
  if (asset.mimeType && !asset.mimeType.toLowerCase().startsWith('audio/')) throw new Error('Selecciona un archivo de audio compatible.');
  const hash = sha256.create();
  for (let position = 0; position < info.size; position += HASH_CHUNK_BYTES) {
    const length = Math.min(HASH_CHUNK_BYTES, info.size - position);
    const base64 = await FileSystem.readAsStringAsync(asset.uri, {
      encoding: FileSystem.EncodingType.Base64, position, length,
    });
    const bytes = toByteArray(base64);
    if (bytes.length !== length) {
      bytes.fill(0);
      throw new Error('No se pudo leer el archivo de audio completo para verificarlo.');
    }
    hash.update(bytes);
    bytes.fill(0);
  }
  const digest = hash.digest();
  return {
    uri: asset.uri, name: asset.name || 'Audio local', size: info.size,
    sha256: fromByteArray(digest).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_'),
  };
}
