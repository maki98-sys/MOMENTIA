import type { LanAuthorizationScope } from './lan-authenticated-connection';

const PROTOCOL = 'MOMENTIA-LAN-RESUME';
const VERSION = 1;
const MAX_TRANSFER_BYTES = 8 * 1024 * 1024;
const CHUNK_BYTES = 180 * 1024;
const MAX_CHUNKS = Math.ceil(MAX_TRANSFER_BYTES / CHUNK_BYTES);
const MAX_CHUNK_BASE64URL_CHARS = Math.ceil(CHUNK_BYTES * 4 / 3);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

type ResumeBase = {
  protocol: typeof PROTOCOL;
  version: typeof VERSION;
  transferId: string;
  scope: LanAuthorizationScope;
};

export type LanResumeRequest = ResumeBase & {
  kind: 'resume-request';
  byteLength: number;
  chunkCount: number;
  sha256: string;
};

export type LanResumeStateMessage = ResumeBase & {
  kind: 'resume-state';
  chunkCount: number;
  receivedIndexes: number[];
  missingIndexes: number[];
};

export type LanResumeChunkMessage = ResumeBase & {
  kind: 'resume-chunk';
  index: number;
  data: string;
};

export type LanResumeCompleteMessage = ResumeBase & {
  kind: 'resume-complete';
  byteLength: number;
  sha256: string;
};

export type LanResumeControlMessage =
  | LanResumeRequest
  | LanResumeStateMessage
  | LanResumeChunkMessage
  | LanResumeCompleteMessage;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function validScope(value: unknown): value is LanAuthorizationScope {
  return isRecord(value)
    && ['EVENT', 'CIRCLE', 'ALBUM'].includes(String(value.type))
    && typeof value.id === 'string' && UUID.test(value.id);
}

function validBase(value: Record<string, unknown>): boolean {
  return value.protocol === PROTOCOL && value.version === VERSION
    && typeof value.transferId === 'string' && UUID.test(value.transferId)
    && validScope(value.scope);
}

function validIndexes(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= MAX_CHUNKS
    && value.every((index, position) => Number.isSafeInteger(index)
      && Number(index) >= 0 && Number(index) < MAX_CHUNKS
      && (position === 0 || Number(index) > Number(value[position - 1])));
}

function validManifest(value: Record<string, unknown>): boolean {
  return Number.isSafeInteger(value.byteLength) && Number(value.byteLength) >= 1
    && Number(value.byteLength) <= MAX_TRANSFER_BYTES
    && Number.isSafeInteger(value.chunkCount) && Number(value.chunkCount) >= 1
    && Number(value.chunkCount) <= MAX_CHUNKS
    && value.chunkCount === Math.ceil(Number(value.byteLength) / CHUNK_BYTES)
    && typeof value.sha256 === 'string' && HASH.test(value.sha256);
}

export function validateLanResumeControlMessage(value: unknown): LanResumeControlMessage {
  if (!isRecord(value) || !validBase(value)) {
    throw new Error('El mensaje de reanudación LAN no tiene identidad, versión o alcance válidos.');
  }

  if (value.kind === 'resume-request' && validManifest(value)) {
    return value as unknown as LanResumeRequest;
  }

  if (value.kind === 'resume-state'
    && Number.isSafeInteger(value.chunkCount) && Number(value.chunkCount) >= 1 && Number(value.chunkCount) <= MAX_CHUNKS
    && validIndexes(value.receivedIndexes) && validIndexes(value.missingIndexes)
    && [...value.receivedIndexes, ...value.missingIndexes].every(index => index < Number(value.chunkCount))) {
    const received = new Set(value.receivedIndexes);
    if (value.missingIndexes.some(index => received.has(index))
      || received.size + value.missingIndexes.length !== Number(value.chunkCount)) {
      throw new Error('El estado de fragmentos LAN contiene índices contradictorios.');
    }
    return value as unknown as LanResumeStateMessage;
  }

  if (value.kind === 'resume-chunk'
    && Number.isSafeInteger(value.index) && Number(value.index) >= 0 && Number(value.index) < MAX_CHUNKS
    && typeof value.data === 'string' && value.data.length > 0
    && value.data.length <= MAX_CHUNK_BASE64URL_CHARS && BASE64URL.test(value.data)) {
    return value as unknown as LanResumeChunkMessage;
  }

  if (value.kind === 'resume-complete'
    && Number.isSafeInteger(value.byteLength) && Number(value.byteLength) >= 1
    && Number(value.byteLength) <= MAX_TRANSFER_BYTES
    && typeof value.sha256 === 'string' && HASH.test(value.sha256)) {
    return value as unknown as LanResumeCompleteMessage;
  }

  throw new Error('El mensaje de control de reanudación LAN no es válido.');
}

export function encodeLanResumeControlMessage(message: LanResumeControlMessage): Uint8Array {
  const validated = validateLanResumeControlMessage(message);
  return new TextEncoder().encode(JSON.stringify(validated));
}

export function decodeLanResumeControlMessage(payload: Uint8Array): LanResumeControlMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
  } catch {
    throw new Error('El mensaje de control de reanudación LAN no contiene JSON UTF-8 válido.');
  }
  return validateLanResumeControlMessage(parsed);
}
