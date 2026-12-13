import * as SecureStore from 'expo-secure-store';
import { getRandomBytesAsync, randomUUID } from 'expo-crypto';
import { x25519 } from '@noble/curves/ed25519.js';
import { encodeJournalBase64Url, decodeJournalBase64Url } from './crypto';

const PRIVATE_KEY_PREFIX = 'momentia.couple-journal.device-key.v1.';
const KEY_BYTES = 32;

export type JournalDeviceIdentity = { deviceId: string; publicKey: string };

export async function createJournalDeviceIdentity(spaceId: string): Promise<JournalDeviceIdentity> {
  if (!spaceId) throw new Error('A couple space is required.');
  const deviceId = randomUUID();
  const privateKey = await getRandomBytesAsync(KEY_BYTES);
  const publicKey = x25519.getPublicKey(privateKey);
  await SecureStore.setItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${deviceId}`, encodeJournalBase64Url(privateKey));
  privateKey.fill(0);
  return { deviceId, publicKey: encodeJournalBase64Url(publicKey) };
}

export async function loadJournalDevicePrivateKey(spaceId: string, deviceId: string): Promise<Uint8Array> {
  const encoded = await SecureStore.getItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${deviceId}`);
  if (!encoded) throw new Error('This device does not hold the private key for the couple journal.');
  const key = decodeJournalBase64Url(encoded);
  if (key.length !== KEY_BYTES) throw new Error('The stored journal device key is invalid.');
  return key;
}

export async function deleteJournalDevicePrivateKey(spaceId: string, deviceId: string): Promise<void> {
  await SecureStore.deleteItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${deviceId}`);
}
