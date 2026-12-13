import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import * as SecureStore from 'expo-secure-store';
import { getRandomBytesAsync, randomUUID } from 'expo-crypto';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const ENVELOPE_ALGORITHM = 'X25519-HKDF-SHA256-AES256GCM' as const;
const VERSION = 1;
const PRIVATE_KEY_PREFIX = 'momentia.couple-journal.device-key.v1.';
const encoder = new TextEncoder();

export type JournalKeyEnvelope = {
  algorithm: typeof ENVELOPE_ALGORITHM;
  encryptedKey: string;
  nonce: string;
  keyVersion: number;
};

export type JournalDeviceIdentity = {
  deviceId: string;
  publicKey: string;
};

const toBase64Url = (value: Uint8Array) => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < value.length; i += 3) {
    const a = value[i], b = value[i + 1], c = value[i + 2];
    out += alphabet[a >> 2] + alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (b !== undefined) out += alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)];
    if (c !== undefined) out += alphabet[c & 63];
  }
  return out;
};

const fromBase64Url = (value: string) => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url value.');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const output = new Uint8Array(Math.floor(value.length * 3 / 4));
  let buffer = 0, bits = 0, offset = 0;
  for (const char of value) {
    buffer = (buffer << 6) | alphabet.indexOf(char);
    bits += 6;
    if (bits >= 8) { bits -= 8; output[offset++] = (buffer >> bits) & 255; }
  }
  return output.slice(0, offset);
};

function aadFor(spaceId: string, ownerUserId: string, recipientUserId: string, keyVersion: number): Uint8Array {
  if (!spaceId || !ownerUserId || !recipientUserId || ownerUserId === recipientUserId
    || !Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error('Invalid couple journal key context.');
  return encoder.encode(`MOMENTIA-COUPLE-JOURNAL-KEY-V${VERSION}|${spaceId}|${ownerUserId}|${recipientUserId}|${keyVersion}`);
}

function deriveEnvelopeKey(sharedSecret: Uint8Array, aad: Uint8Array): Uint8Array {
  return hkdf(sha256, sharedSecret, sha256(aad), encoder.encode('MOMENTIA-COUPLE-JOURNAL-ENVELOPE-AES256GCM-V1'), KEY_BYTES);
}

export async function createJournalDeviceIdentity(spaceId: string): Promise<JournalDeviceIdentity> {
  if (!spaceId) throw new Error('A couple space is required.');
  const deviceId = randomUUID();
  const privateKey = await getRandomBytesAsync(KEY_BYTES);
  const publicKey = x25519.getPublicKey(privateKey);
  await SecureStore.setItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${deviceId}`, toBase64Url(privateKey));
  privateKey.fill(0);
  return { deviceId, publicKey: toBase64Url(publicKey) };
}

export async function loadJournalDevicePrivateKey(spaceId: string, deviceId: string): Promise<Uint8Array> {
  const encoded = await SecureStore.getItemAsync(`${PRIVATE_KEY_PREFIX}${spaceId}.${deviceId}`);
  if (!encoded) throw new Error('This device does not hold the private key for the couple journal.');
  const key = fromBase64Url(encoded);
  if (key.length !== KEY_BYTES) throw new Error('The stored journal device key is invalid.');
  return key;
}

export async function createJournalKeyEnvelope(input: {
  spaceId: string; ownerUserId: string; recipientUserId: string; keyVersion: number;
  recipientPublicKey: string; journalKey: Uint8Array;
  randomBytes?: (length: number) => Promise<Uint8Array>;
}): Promise<JournalKeyEnvelope> {
  if (input.journalKey.length !== KEY_BYTES) throw new Error('Journal content keys must contain 32 bytes.');
  const random = input.randomBytes ?? getRandomBytesAsync;
  const recipientPublic = fromBase64Url(input.recipientPublicKey);
  if (recipientPublic.length !== KEY_BYTES) throw new Error('The recipient public key is invalid.');
  const ephemeralPrivate = await random(KEY_BYTES);
  const ephemeralPublic = x25519.getPublicKey(ephemeralPrivate);
  const shared = x25519.getSharedSecret(ephemeralPrivate, recipientPublic);
  const aad = aadFor(input.spaceId, input.ownerUserId, input.recipientUserId, input.keyVersion);
  const key = deriveEnvelopeKey(shared, aad);
  const nonce = await random(NONCE_BYTES);
  try {
    const ciphertext = gcm(key, nonce, aad).encrypt(input.journalKey);
    const combined = new Uint8Array(ephemeralPublic.length + ciphertext.length);
    combined.set(ephemeralPublic);
    combined.set(ciphertext, ephemeralPublic.length);
    return { algorithm: ENVELOPE_ALGORITHM, encryptedKey: toBase64Url(combined), nonce: toBase64Url(nonce), keyVersion: input.keyVersion };
  } finally {
    ephemeralPrivate.fill(0); shared.fill(0); key.fill(0);
  }
}

export function openJournalKeyEnvelope(input: {
  spaceId: string; ownerUserId: string; recipientUserId: string; keyVersion: number;
  recipientPrivateKey: Uint8Array; envelope: JournalKeyEnvelope;
}): Uint8Array {
  if (input.envelope.algorithm !== ENVELOPE_ALGORITHM || input.envelope.keyVersion !== input.keyVersion) {
    throw new Error('Unsupported or mismatched couple journal key envelope.');
  }
  const combined = fromBase64Url(input.envelope.encryptedKey);
  const nonce = fromBase64Url(input.envelope.nonce);
  if (combined.length !== 32 + KEY_BYTES + 16 || nonce.length !== NONCE_BYTES) throw new Error('Malformed couple journal key envelope.');
  const ephemeralPublic = combined.slice(0, 32);
  const shared = x25519.getSharedSecret(input.recipientPrivateKey, ephemeralPublic);
  const aad = aadFor(input.spaceId, input.ownerUserId, input.recipientUserId, input.keyVersion);
  const key = deriveEnvelopeKey(shared, aad);
  try {
    return gcm(key, nonce, aad).decrypt(combined.slice(32));
  } finally {
    shared.fill(0); key.fill(0);
  }
}

function entryAad(spaceId: string, entryId: string, keyVersion: number): Uint8Array {
  if (!spaceId || !entryId || !Number.isSafeInteger(keyVersion) || keyVersion < 1) {
    throw new Error('Invalid couple journal entry context.');
  }
  return encoder.encode(`MOMENTIA-COUPLE-JOURNAL-ENTRY-V${VERSION}|${spaceId}|${entryId}|${keyVersion}`);
}

export async function encryptJournalEntry(input: {
  spaceId: string; entryId: string; keyVersion: number; journalKey: Uint8Array;
  plaintext: string; randomBytes?: (length: number) => Promise<Uint8Array>;
}): Promise<{ ciphertext: string; nonce: string; encryptionVersion: 1; keyVersion: number }> {
  if (input.journalKey.length !== KEY_BYTES) throw new Error('Journal content keys must contain 32 bytes.');
  const nonce = await (input.randomBytes ?? getRandomBytesAsync)(NONCE_BYTES);
  const aad = entryAad(input.spaceId, input.entryId, input.keyVersion);
  const ciphertext = gcm(input.journalKey, nonce, aad).encrypt(encoder.encode(input.plaintext));
  return { ciphertext: toBase64Url(ciphertext), nonce: toBase64Url(nonce), encryptionVersion: 1, keyVersion: input.keyVersion };
}

export function decryptJournalEntry(input: {
  spaceId: string; entryId: string; keyVersion: number; journalKey: Uint8Array;
  ciphertext: string; nonce: string;
}): string {
  const plaintext = gcm(input.journalKey, fromBase64Url(input.nonce), entryAad(input.spaceId, input.entryId, input.keyVersion))
    .decrypt(fromBase64Url(input.ciphertext));
  return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
}
