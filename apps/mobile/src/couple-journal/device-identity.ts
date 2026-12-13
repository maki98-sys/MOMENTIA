import * as SecureStore from 'expo-secure-store';
import { getRandomBytesAsync, randomUUID } from 'expo-crypto';
import { x25519 } from '@noble/curves/ed25519.js';
import { encodeJournalBase64Url, decodeJournalBase64Url } from './crypto';

const PRIVATE_KEY_PREFIX = 'momentia.couple-journal.device-key.v1.';
const PUBLIC_KEY_PREFIX = 'momentia.couple-journal.device-public.v1.';
const CURRENT_DEVICE_PREFIX = 'momentia.couple-journal.current-device.v1.';
const CONTENT_KEY_PREFIX = 'momentia.couple-journal.content-key.v1.';
const KEY_BYTES = 32;

export type JournalDeviceIdentity = { deviceId: string; publicKey: string };

export async function createJournalDeviceIdentity(spaceId: string): Promise<JournalDeviceIdentity> {
  if (!spaceId) throw new Error('A couple space is required.');
  const currentIdKey = CURRENT_DEVICE_PREFIX + spaceId;
  const existingId = await SecureStore.getItemAsync(currentIdKey);
  if (existingId) {
    const [privateKey, publicKey] = await Promise.all([
      SecureStore.getItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${existingId}`),
      SecureStore.getItemAsync(`${PUBLIC_KEY_PREFIX}${spaceId}.${existingId}`),
    ]);
    if (privateKey && publicKey && decodeJournalBase64Url(privateKey).length === KEY_BYTES
      && decodeJournalBase64Url(publicKey).length === KEY_BYTES) return { deviceId: existingId, publicKey };
    throw new Error('La identidad segura de este dispositivo está incompleta. No se generará otra clave automáticamente.');
  }
  const deviceId = randomUUID();
  const privateKey = await getRandomBytesAsync(KEY_BYTES);
  const publicKey = x25519.getPublicKey(privateKey);
  try {
    await SecureStore.setItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${deviceId}`, encodeJournalBase64Url(privateKey));
    await SecureStore.setItemAsync(`${PUBLIC_KEY_PREFIX}${spaceId}.${deviceId}`, encodeJournalBase64Url(publicKey));
    await SecureStore.setItemAsync(currentIdKey, deviceId);
  } catch (error) {
    await SecureStore.deleteItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${deviceId}`).catch(() => undefined);
    await SecureStore.deleteItemAsync(`${PUBLIC_KEY_PREFIX}${spaceId}.${deviceId}`).catch(() => undefined);
    throw error;
  } finally {
    privateKey.fill(0);
  }
  return { deviceId, publicKey: encodeJournalBase64Url(publicKey) };
}

export async function loadJournalDevicePrivateKey(spaceId: string, deviceId: string): Promise<Uint8Array> {
  const encoded = await SecureStore.getItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${deviceId}`);
  if (!encoded) throw new Error('Este dispositivo no conserva la clave privada del diario de pareja.');
  const key = decodeJournalBase64Url(encoded);
  if (key.length !== KEY_BYTES) throw new Error('La clave privada almacenada no es válida.');
  return key;
}

export async function saveJournalContentKey(spaceId: string, keyVersion: number, key: Uint8Array): Promise<void> {
  if (!spaceId || !Number.isSafeInteger(keyVersion) || keyVersion < 1 || key.length !== KEY_BYTES) {
    throw new Error('Invalid journal content key.');
  }
  await SecureStore.setItemAsync(`${CONTENT_KEY_PREFIX}${spaceId}.${keyVersion}`, encodeJournalBase64Url(key));
}

export async function loadJournalContentKey(spaceId: string, keyVersion: number): Promise<Uint8Array | null> {
  const value = await SecureStore.getItemAsync(`${CONTENT_KEY_PREFIX}${spaceId}.${keyVersion}`);
  if (!value) return null;
  const key = decodeJournalBase64Url(value);
  if (key.length !== KEY_BYTES) throw new Error('La clave del diario guardada no es válida.');
  return key;
}

export async function deleteJournalDevicePrivateKey(spaceId: string, deviceId: string): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${deviceId}`),
    SecureStore.deleteItemAsync(`${PUBLIC_KEY_PREFIX}${spaceId}.${deviceId}`),
    SecureStore.deleteItemAsync(CURRENT_DEVICE_PREFIX + spaceId),
  ]);
}
