import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { fromByteArray, toByteArray } from 'base64-js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';

const PROTOCOL_VERSION = 1 as const;
const KEY_BYTES = 32;
const NONCE_PREFIX_BYTES = 16;
const NONCE_BYTES = 24;
const TAG_BYTES = 16;
const MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_SEQUENCE = (1n << 64n) - 1n;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const SEQUENCE_PATTERN = /^(0|[1-9][0-9]{0,19})$/;
const FRAME_MARKER = 'MOMENTIA-LAN-FRAME-V1';

export type LanSecureRole = 'initiator' | 'responder';
export type LanSecureFrameType = 'control' | 'sync' | 'media';

export type LanSecureEnvelope = {
  version: typeof PROTOCOL_VERSION;
  from: string;
  to: string;
  sequence: string;
  ciphertext: string;
};

export type LanSecureFrame = {
  type: LanSecureFrameType;
  payload: Uint8Array;
  from: string;
  to: string;
  sequence: bigint;
};

export type LanSecureChannel = {
  encrypt(type: LanSecureFrameType, payload: Uint8Array): LanSecureEnvelope;
  decrypt(envelope: LanSecureEnvelope): LanSecureFrame;
  close(): void;
};

function encodeBase64Url(bytes: Uint8Array): string {
  return fromByteArray(bytes).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
}

function decodeBase64Url(value: string): Uint8Array {
  if (!value || !BASE64URL_PATTERN.test(value)) throw new Error('El ciphertext LAN no tiene formato Base64URL.');
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  return toByteArray(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
}

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function decodeUtf8(value: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(value);
}

function buildNonce(prefix: Uint8Array, sequence: bigint): Uint8Array {
  const nonce = new Uint8Array(NONCE_BYTES);
  nonce.set(prefix, 0);
  for (let index = 0; index < 8; index += 1) {
    nonce[NONCE_PREFIX_BYTES + index] = Number((sequence >> BigInt((7 - index) * 8)) & 0xffn);
  }
  return nonce;
}

function encodePlaintextHeader(
  from: string,
  to: string,
  sequence: bigint,
  type: LanSecureFrameType,
): Uint8Array {
  return encodeUtf8(JSON.stringify({
    marker: FRAME_MARKER,
    from,
    to,
    sequence: sequence.toString(),
    type,
  }));
}

function joinBytes(header: Uint8Array, payload: Uint8Array): Uint8Array {
  const result = new Uint8Array(4 + header.length + payload.length);
  new DataView(result.buffer).setUint32(0, header.length, false);
  result.set(header, 4);
  result.set(payload, 4 + header.length);
  return result;
}

function validIdentity(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function parseSequence(value: string): bigint {
  if (!SEQUENCE_PATTERN.test(value)) throw new Error('El contador de secuencia LAN no es válido.');
  const sequence = BigInt(value);
  if (sequence > MAX_SEQUENCE) throw new Error('El contador de secuencia LAN excede el límite.');
  return sequence;
}

/**
 * Creates an encrypted, ordered, per-connection channel after the mutual
 * pairing handshake has succeeded. A fresh session key is required per connection.
 *
 * The channel uses XChaCha20-Poly1305 with distinct directional keys and
 * nonce prefixes. Sequence numbers are authenticated inside the ciphertext,
 * checked strictly in order, and never persisted or reused after reconnect.
 */
export function createLanSecureChannel(options: {
  sessionKey: Uint8Array;
  localRole: LanSecureRole;
  initiatorId: string;
  responderId: string;
}): LanSecureChannel {
  const { sessionKey, localRole, initiatorId, responderId } = options;
  if (sessionKey.length !== KEY_BYTES) throw new Error('La clave de sesión LAN debe contener 32 bytes.');
  if (!validIdentity(initiatorId) || !validIdentity(responderId) || initiatorId === responderId) {
    throw new Error('Las identidades del canal LAN no son válidas.');
  }

  const material = hkdf(
    sha256,
    sessionKey,
    new Uint8Array(0),
    encodeUtf8(`MOMENTIA-LAN-CHANNEL-V${PROTOCOL_VERSION}|${initiatorId}|${responderId}`),
    2 * (KEY_BYTES + NONCE_PREFIX_BYTES),
  );

  const initiatorToResponderKey = material.slice(0, KEY_BYTES);
  const initiatorToResponderPrefix = material.slice(KEY_BYTES, KEY_BYTES + NONCE_PREFIX_BYTES);
  const responderToInitiatorKey = material.slice(KEY_BYTES + NONCE_PREFIX_BYTES, 2 * KEY_BYTES + NONCE_PREFIX_BYTES);
  const responderToInitiatorPrefix = material.slice(2 * KEY_BYTES + NONCE_PREFIX_BYTES);

  const sendingInitiator = localRole === 'initiator';
  const sendKey = sendingInitiator ? initiatorToResponderKey : responderToInitiatorKey;
  const sendPrefix = sendingInitiator ? initiatorToResponderPrefix : responderToInitiatorPrefix;
  const receiveKey = sendingInitiator ? responderToInitiatorKey : initiatorToResponderKey;
  const receivePrefix = sendingInitiator ? responderToInitiatorPrefix : initiatorToResponderPrefix;
  const localId = sendingInitiator ? initiatorId : responderId;
  const remoteId = sendingInitiator ? responderId : initiatorId;

  material.fill(0);
  let sendSequence = 0n;
  let receiveSequence = 0n;
  let closed = false;

  function assertOpen(): void {
    if (closed) throw new Error('El canal LAN ya está cerrado.');
  }

  return {
    encrypt(type, payload) {
      assertOpen();
      if (!['control', 'sync', 'media'].includes(type)) throw new Error('Tipo de frame LAN no permitido.');
      if (!(payload instanceof Uint8Array) || payload.length > MAX_PAYLOAD_BYTES) {
        throw new Error('El contenido del frame LAN supera el límite de 256 KB.');
      }
      if (sendSequence > MAX_SEQUENCE) throw new Error('Se agotó el contador del canal LAN; debe emparejarse de nuevo.');

      const sequence = sendSequence;
      const header = encodePlaintextHeader(localId, remoteId, sequence, type);
      const plaintext = joinBytes(header, payload);
      const ciphertext = xchacha20poly1305(sendKey, buildNonce(sendPrefix, sequence)).encrypt(plaintext);
      sendSequence += 1n;

      return {
        version: PROTOCOL_VERSION,
        from: localId,
        to: remoteId,
        sequence: sequence.toString(),
        ciphertext: encodeBase64Url(ciphertext),
      };
    },

    decrypt(envelope) {
      assertOpen();
      if (
        envelope.version !== PROTOCOL_VERSION
        || envelope.from !== remoteId
        || envelope.to !== localId
        || !validIdentity(envelope.from)
        || !validIdentity(envelope.to)
      ) {
        throw new Error('El frame LAN no pertenece a este canal.');
      }
      const sequence = parseSequence(envelope.sequence);
      if (sequence !== receiveSequence) throw new Error('Frame LAN repetido, desordenado o fuera de secuencia.');

      const ciphertext = decodeBase64Url(envelope.ciphertext);
      if (ciphertext.length < TAG_BYTES + 4 || ciphertext.length > MAX_PAYLOAD_BYTES + 1024) {
        throw new Error('El tamaño del frame cifrado LAN no es válido.');
      }
      const plaintext = xchacha20poly1305(receiveKey, buildNonce(receivePrefix, sequence)).decrypt(ciphertext);
      if (plaintext.length < 4) throw new Error('El frame LAN está incompleto.');

      const headerLength = new DataView(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength).getUint32(0, false);
      if (headerLength < 2 || headerLength > 1024 || 4 + headerLength > plaintext.length) {
        throw new Error('La cabecera autenticada del frame LAN no es válida.');
      }

      const header = JSON.parse(decodeUtf8(plaintext.subarray(4, 4 + headerLength))) as {
        marker?: string;
        from?: string;
        to?: string;
        sequence?: string;
        type?: string;
      };
      if (
        header.marker !== FRAME_MARKER
        || header.from !== remoteId
        || header.to !== localId
        || header.sequence !== sequence.toString()
        || !['control', 'sync', 'media'].includes(header.type ?? '')
      ) {
        throw new Error('La cabecera autenticada del frame LAN no coincide con el canal.');
      }

      const payload = plaintext.slice(4 + headerLength);
      if (payload.length > MAX_PAYLOAD_BYTES) throw new Error('El contenido del frame LAN supera el límite de 256 KB.');
      receiveSequence += 1n;
      return {
        type: header.type as LanSecureFrameType,
        payload,
        from: remoteId,
        to: localId,
        sequence,
      };
    },

    close() {
      if (closed) return;
      closed = true;
      sendKey.fill(0);
      sendPrefix.fill(0);
      receiveKey.fill(0);
      receivePrefix.fill(0);
    },
  };
}
