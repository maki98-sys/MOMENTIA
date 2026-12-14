import { fromByteArray, toByteArray } from 'base64-js';
import { gcm } from '@noble/ciphers/aes.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const encodeApiBase64 = (value: Uint8Array) => fromByteArray(value);
const decodeApiBase64 = (value: string) => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('Invalid journal payload encoding.');
  const decoded = toByteArray(value);
  if (fromByteArray(decoded) !== value) throw new Error('Non-canonical journal payload encoding.');
  return decoded;
};

const ENVELOPE_ALGORITHM = 'X25519-HKDF-SHA256-AES256GCM' as const;
const VERSION = 1;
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

export const encodeJournalBase64Url = (value: Uint8Array) => {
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

export const decodeJournalBase64Url = (value: string) => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url value.');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const output = new Uint8Array(Math.floor(value.length * 3 / 4));
  let buffer = 0, bits = 0, offset = 0;
  for (const char of value) {
    buffer = (buffer << 6) | alphabet.indexOf(char);
    bits += 6;
    if (bits >= 8) { bits -= 8; output[offset++] = (buffer >> bits) & 255; }
  }
  const decoded = output.slice(0, offset);
  if (encodeJournalBase64Url(decoded) !== value) throw new Error('Non-canonical base64url value.');
  return decoded;
};

function aadFor(spaceId: string, ownerUserId: string, recipientUserId: string, keyVersion: number): Uint8Array {
  if (!spaceId || !ownerUserId || !recipientUserId || ownerUserId === recipientUserId
    || !Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error('Invalid couple journal key context.');
  return encoder.encode(`MOMENTIA-COUPLE-JOURNAL-KEY-V${VERSION}|${spaceId}|${ownerUserId}|${recipientUserId}|${keyVersion}`);
}

function deriveEnvelopeKey(sharedSecret: Uint8Array, aad: Uint8Array): Uint8Array {
  return hkdf(sha256, sharedSecret, sha256(aad), encoder.encode('MOMENTIA-COUPLE-JOURNAL-ENVELOPE-AES256GCM-V1'), KEY_BYTES);
}

export async function createJournalKeyEnvelope(input: {
  spaceId: string; ownerUserId: string; recipientUserId: string; keyVersion: number;
  recipientPublicKey: string; journalKey: Uint8Array;
  randomBytes: (length: number) => Promise<Uint8Array>;
}): Promise<JournalKeyEnvelope> {
  if (input.journalKey.length !== KEY_BYTES) throw new Error('Journal content keys must contain 32 bytes.');
  const random = input.randomBytes;
  const recipientPublic = decodeJournalBase64Url(input.recipientPublicKey);
  if (recipientPublic.length !== KEY_BYTES) throw new Error('The recipient public key is invalid.');
  const ephemeralPrivate = await random(KEY_BYTES);
  let shared: Uint8Array | undefined;
  let key: Uint8Array | undefined;
  try {
    if (ephemeralPrivate.length !== KEY_BYTES) throw new Error('The ephemeral private key source returned an invalid length.');
    const ephemeralPublic = x25519.getPublicKey(ephemeralPrivate);
    shared = x25519.getSharedSecret(ephemeralPrivate, recipientPublic);
    const aad = aadFor(input.spaceId, input.ownerUserId, input.recipientUserId, input.keyVersion);
    key = deriveEnvelopeKey(shared, aad);
    const nonce = await random(NONCE_BYTES);
    if (nonce.length !== NONCE_BYTES) throw new Error('The journal nonce source returned an invalid length.');
    const ciphertext = gcm(key, nonce, aad).encrypt(input.journalKey);
    const combined = new Uint8Array(ephemeralPublic.length + ciphertext.length);
    combined.set(ephemeralPublic);
    combined.set(ciphertext, ephemeralPublic.length);
    return { algorithm: ENVELOPE_ALGORITHM, encryptedKey: encodeApiBase64(combined), nonce: encodeApiBase64(nonce), keyVersion: input.keyVersion };
  } finally {
    ephemeralPrivate.fill(0); shared?.fill(0); key?.fill(0);
  }
}

export function openJournalKeyEnvelope(input: {
  spaceId: string; ownerUserId: string; recipientUserId: string; keyVersion: number;
  recipientPrivateKey: Uint8Array; envelope: JournalKeyEnvelope;
}): Uint8Array {
  if (input.envelope.algorithm !== ENVELOPE_ALGORITHM || input.envelope.keyVersion !== input.keyVersion) {
    throw new Error('Unsupported or mismatched couple journal key envelope.');
  }
  const combined = decodeApiBase64(input.envelope.encryptedKey);
  const nonce = decodeApiBase64(input.envelope.nonce);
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
  plaintext: string; randomBytes: (length: number) => Promise<Uint8Array>;
}): Promise<{ ciphertext: string; nonce: string; encryptionVersion: 1; keyVersion: number }> {
  if (input.journalKey.length !== KEY_BYTES) throw new Error('Journal content keys must contain 32 bytes.');
  const nonce = await input.randomBytes(NONCE_BYTES);
  if (nonce.length !== NONCE_BYTES) throw new Error('The journal nonce source returned an invalid length.');
  const aad = entryAad(input.spaceId, input.entryId, input.keyVersion);
  const plaintext = encoder.encode(input.plaintext);
  try {
    const ciphertext = gcm(input.journalKey, nonce, aad).encrypt(plaintext);
    return { ciphertext: encodeApiBase64(ciphertext), nonce: encodeApiBase64(nonce), encryptionVersion: 1, keyVersion: input.keyVersion };
  } finally {
    plaintext.fill(0);
  }
}

export function decryptJournalEntry(input: {
  spaceId: string; entryId: string; keyVersion: number; journalKey: Uint8Array;
  ciphertext: string; nonce: string;
}): string {
  const plaintext = gcm(input.journalKey, decodeApiBase64(input.nonce), entryAad(input.spaceId, input.entryId, input.keyVersion))
    .decrypt(decodeApiBase64(input.ciphertext));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
  } finally {
    plaintext.fill(0);
  }
}
