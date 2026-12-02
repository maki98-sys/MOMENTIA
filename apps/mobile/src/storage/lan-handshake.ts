import { fromByteArray, toByteArray } from 'base64-js';
import { hkdf } from '@noble/hashes/hkdf';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';

const PROTOCOL_VERSION = '1';
const SECRET_BYTES = 32;
const NONCE_BYTES = 32;
const SESSION_KEY_BYTES = 32;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

export type LanHandshakeHello = {
  protocolVersion: typeof PROTOCOL_VERSION;
  instanceId: string;
  nonce: string;
};

export type LanHandshakeRole = 'initiator' | 'responder';
export type LanSessionKey = Uint8Array;
export type LanRandomBytes = (length: number) => Promise<Uint8Array>;

async function secureRandomBytes(length: number): Promise<Uint8Array> {
  const Crypto = await import('expo-crypto');
  return Crypto.getRandomBytesAsync(length);
}

function encodeBase64Url(bytes: Uint8Array): string {
  return fromByteArray(bytes).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
}

function decodeBase64Url(value: string): Uint8Array {
  if (!value || !BASE64URL_PATTERN.test(value)) throw new Error('El valor Base64URL no es válido.');
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return toByteArray(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
}

function ascii(value: string): Uint8Array {
  return Uint8Array.from(value, character => character.charCodeAt(0));
}

function concatBytes(...values: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(values.reduce((sum, value) => sum + value.length, 0));
  let offset = 0;
  for (const value of values) {
    result.set(value, offset);
    offset += value.length;
  }
  return result;
}

function validateHello(hello: LanHandshakeHello): Uint8Array {
  if (hello.protocolVersion !== PROTOCOL_VERSION || !UUID_PATTERN.test(hello.instanceId)) {
    throw new Error('La identidad o versión del protocolo LAN no es válida.');
  }
  const nonce = decodeBase64Url(hello.nonce);
  if (nonce.length !== NONCE_BYTES) throw new Error('El nonce LAN debe contener 32 bytes.');
  return nonce;
}

function validatePairingSecret(secret: string): Uint8Array {
  const bytes = decodeBase64Url(secret);
  if (bytes.length !== SECRET_BYTES) throw new Error('El secreto de emparejamiento debe contener 32 bytes.');
  return bytes;
}

/**
 * Generates a one-time QR pairing secret. Do not persist or log this value.
 * The user must explicitly approve sharing it with the intended nearby device.
 */
export async function createLanPairingSecret(randomBytes: LanRandomBytes = secureRandomBytes): Promise<string> {
  return encodeBase64Url(await randomBytes(SECRET_BYTES));
}

/** Creates a fresh hello message. Generate a new hello for every handshake attempt. */
export async function createLanHandshakeHello(instanceId: string, randomBytes: LanRandomBytes = secureRandomBytes): Promise<LanHandshakeHello> {
  if (!UUID_PATTERN.test(instanceId)) throw new Error('El identificador del dispositivo no es válido.');
  return {
    protocolVersion: PROTOCOL_VERSION,
    instanceId,
    nonce: encodeBase64Url(await randomBytes(NONCE_BYTES)),
  };
}

/**
 * Derives the same session key on both peers. Initiator/responder order is fixed
 * in the transcript, so swapping roles or peer identities produces a different key.
 */
export function deriveLanSessionKey(
  pairingSecret: string,
  initiator: LanHandshakeHello,
  responder: LanHandshakeHello,
): LanSessionKey {
  const secret = validatePairingSecret(pairingSecret);
  try {
    const initiatorNonce = validateHello(initiator);
    const responderNonce = validateHello(responder);
    if (initiator.instanceId === responder.instanceId) throw new Error('No se puede emparejar el mismo dispositivo.');

    const salt = concatBytes(initiatorNonce, responderNonce);
    const info = ascii(`MOMENTIA-LAN-HANDSHAKE-v${PROTOCOL_VERSION}`);
    return hkdf(sha256, secret, salt, info, SESSION_KEY_BYTES);
  } finally {
    // The decoded raw pairing key is mutable even though the QR representation is a JS string.
    secret.fill(0);
  }
}

/** Returns a role-bound HMAC proof for the two fresh hello messages. */
export function createLanHandshakeProof(
  sessionKey: LanSessionKey,
  role: LanHandshakeRole,
  initiator: LanHandshakeHello,
  responder: LanHandshakeHello,
): string {
  if (sessionKey.length !== SESSION_KEY_BYTES) throw new Error('La clave de sesión LAN no es válida.');
  validateHello(initiator);
  validateHello(responder);
  const transcript = [
    'MOMENTIA-LAN-PROOF',
    PROTOCOL_VERSION,
    role,
    initiator.instanceId,
    responder.instanceId,
    initiator.nonce,
    responder.nonce,
  ].join('|');
  return encodeBase64Url(hmac(sha256, sessionKey, ascii(transcript)));
}

/** Constant-work comparison for fixed-size HMAC proofs. */
export function verifyLanHandshakeProof(
  sessionKey: LanSessionKey,
  role: LanHandshakeRole,
  initiator: LanHandshakeHello,
  responder: LanHandshakeHello,
  receivedProof: string,
): boolean {
  let received: Uint8Array;
  try {
    received = decodeBase64Url(receivedProof);
  } catch {
    return false;
  }
  if (received.length !== 32 || sessionKey.length !== SESSION_KEY_BYTES) return false;
  const expected = decodeBase64Url(createLanHandshakeProof(sessionKey, role, initiator, responder));
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected[index] ^ received[index];
  }
  return difference === 0;
}

/** Best-effort in-memory key zeroization when a handshake/session is discarded. */
export function destroyLanSessionKey(sessionKey: LanSessionKey): void {
  sessionKey.fill(0);
}
