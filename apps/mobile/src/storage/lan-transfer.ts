import { sha256 } from '@noble/hashes/sha256';
import { fromByteArray, toByteArray } from 'base64-js';
import type { LanAuthorizationScope } from './lan-authenticated-connection';
import type { LanSecureFrame } from './lan-secure-channel';
import type { LanTcpSecureConnection } from './lan-tcp-transport';

const VERSION = 1;
const MAX_TRANSFER_BYTES = 8 * 1024 * 1024;
const CHUNK_BYTES = 180 * 1024;
const MAX_CHUNKS = Math.ceil(MAX_TRANSFER_BYTES / CHUNK_BYTES);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

type Manifest = {
  protocol: 'MOMENTIA-LAN-TRANSFER';
  version: 1;
  kind: 'manifest';
  transferId: string;
  scope: LanAuthorizationScope;
  byteLength: number;
  chunkCount: number;
  sha256: string;
};

type Chunk = {
  protocol: 'MOMENTIA-LAN-TRANSFER';
  version: 1;
  kind: 'chunk';
  transferId: string;
  index: number;
  data: string;
};

type TransferMessage = Manifest | Chunk;

export type LanTransferResult = {
  transferId: string;
  byteLength: number;
  sha256: string;
};

export type LanTransferReceiver = {
  receive(frame: LanSecureFrame): Promise<void>;
  close(): void;
};

function encodeHash(bytes: Uint8Array): string {
  return fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
}

function decodeBase64Url(value: string): Uint8Array {
  if (!value || !BASE64URL.test(value)) throw new Error('El fragmento LAN no tiene formato Base64URL.');
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  return toByteArray(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
}

function concat(chunks: Uint8Array[], length: number): Uint8Array {
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function validateScope(value: unknown, expected: LanAuthorizationScope): value is LanAuthorizationScope {
  if (!isRecord(value)) return false;
  return value.type === expected.type && value.id === expected.id
    && ['EVENT', 'CIRCLE', 'ALBUM'].includes(String(value.type))
    && typeof value.id === 'string' && UUID.test(value.id);
}

/**
 * Sends one bounded JSON bundle through an already authenticated and scope-authorized
 * LAN connection. The receiver verifies the exact resource scope and SHA-256 before
 * invoking its import callback. This is transport only: callers must export/import
 * only records permitted by the current membership policy.
 */
export async function sendLanScopedBundle(
  connection: LanTcpSecureConnection,
  scope: LanAuthorizationScope,
  value: unknown,
  createTransferId: () => Promise<string> = async () => (await import('expo-crypto')).randomUUID(),
  onTransferReady?: (result: LanTransferResult) => void,
  onTransferPrepared?: (manifest: { transferId: string; scope: LanAuthorizationScope; byteLength: number; chunkCount: number; sha256: string }, chunks: Array<{ index: number; data: string }>) => Promise<void>,
): Promise<LanTransferResult> {
  if (!['EVENT', 'CIRCLE', 'ALBUM'].includes(scope.type) || !UUID.test(scope.id)) {
    throw new Error('El alcance del envío LAN no es válido.');
  }
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  if (bytes.length < 1 || bytes.length > MAX_TRANSFER_BYTES) {
    throw new Error('El paquete LAN debe ocupar entre 1 byte y 8 MB.');
  }
  const transferId = await createTransferId();
  if (!transferId || !UUID.test(transferId)) throw new Error('No hay un generador seguro de identificadores para la transferencia LAN.');
  const digest = encodeHash(bytes);
  const chunkCount = Math.ceil(bytes.length / CHUNK_BYTES);
  const result = { transferId, byteLength: bytes.length, sha256: digest };
  onTransferReady?.(result);
  const manifest: Manifest = {
    protocol: 'MOMENTIA-LAN-TRANSFER', version: VERSION, kind: 'manifest',
    transferId, scope, byteLength: bytes.length, chunkCount, sha256: digest,
  };
  try {
    const preparedChunks = Array.from({ length: chunkCount }, (_, index) => {
      const part = bytes.subarray(index * CHUNK_BYTES, Math.min(bytes.length, (index + 1) * CHUNK_BYTES));
      return { index, data: fromByteArray(part).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_') };
    });
    // Persist the complete sender-side copy before the first network frame. A
    // reconnect can then retransmit missing indexes even after the app restarts.
    await onTransferPrepared?.(manifest, preparedChunks);
    connection.send('sync', new TextEncoder().encode(JSON.stringify(manifest)));
    for (const prepared of preparedChunks) {
      const chunk: Chunk = {
        protocol: 'MOMENTIA-LAN-TRANSFER', version: VERSION, kind: 'chunk',
        transferId, index: prepared.index, data: prepared.data,
      };
      connection.send('sync', new TextEncoder().encode(JSON.stringify(chunk)));
    }
    return result;
  } finally {
    bytes.fill(0);
  }
}

export function createLanTransferReceiver(options: {
  scope: LanAuthorizationScope;
  onComplete(value: unknown, result: LanTransferResult): Promise<void> | void;
  onManifest?(manifest: { transferId: string; scope: LanAuthorizationScope; byteLength: number; chunkCount: number; sha256: string }): Promise<void> | void;
  onChunk?(manifest: { transferId: string; scope: LanAuthorizationScope; byteLength: number; chunkCount: number; sha256: string }, chunk: { index: number; data: string }): Promise<void> | void;
  onError?(error: Error): void;
}): LanTransferReceiver {
  let manifest: Manifest | null = null;
  let chunks: Array<Uint8Array | undefined> = [];
  let receivedBytes = 0;
  let closed = false;
  let completing = false;

  const fail = (message: string): never => {
    close();
    const error = new Error(message);
    options.onError?.(error);
    throw error;
  };

  const close = () => {
    if (closed) return;
    closed = true;
    for (const chunk of chunks) chunk?.fill(0);
    chunks = [];
    manifest = null;
    receivedBytes = 0;
  };

  return {
    async receive(frame) {
      if (closed) throw new Error('El receptor de transferencia LAN está cerrado.');
      if (frame.type !== 'sync') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.payload));
      } catch {
        return fail('El mensaje de transferencia LAN no contiene JSON válido.');
      }
      if (!isRecord(parsed) || parsed.protocol !== 'MOMENTIA-LAN-TRANSFER' || parsed.version !== VERSION) {
        return fail('La versión o protocolo de transferencia LAN no es válido.');
      }

      if (parsed.kind === 'manifest') {
        if (manifest || completing) return fail('Ya existe una transferencia LAN en curso.');
        if (!UUID.test(String(parsed.transferId)) || !validateScope(parsed.scope, options.scope)) {
          return fail('La transferencia LAN no corresponde al recurso autorizado.');
        }
        if (!Number.isSafeInteger(parsed.byteLength) || Number(parsed.byteLength) < 1 || Number(parsed.byteLength) > MAX_TRANSFER_BYTES
          || !Number.isSafeInteger(parsed.chunkCount) || Number(parsed.chunkCount) < 1 || Number(parsed.chunkCount) > MAX_CHUNKS
          || parsed.chunkCount !== Math.ceil(Number(parsed.byteLength) / CHUNK_BYTES)
          || typeof parsed.sha256 !== 'string' || !HASH.test(parsed.sha256)) {
          return fail('El manifiesto de transferencia LAN excede los límites o es inválido.');
        }
        manifest = parsed as unknown as Manifest;
        chunks = new Array(manifest.chunkCount);
        await options.onManifest?.({ transferId: manifest.transferId, scope: manifest.scope,
          byteLength: manifest.byteLength, chunkCount: manifest.chunkCount, sha256: manifest.sha256 });
        return;
      }

      const activeManifest = manifest;
      if (parsed.kind !== 'chunk' || !activeManifest || completing
        || parsed.transferId !== activeManifest.transferId
        || !Number.isSafeInteger(parsed.index) || Number(parsed.index) < 0 || Number(parsed.index) >= activeManifest.chunkCount
        || typeof parsed.data !== 'string') {
        return fail('El fragmento LAN no corresponde al manifiesto activo.');
      }
      const index = Number(parsed.index);
      if (chunks[index]) return fail('La transferencia LAN contiene un fragmento duplicado.');
      let bytes: Uint8Array;
      try { bytes = decodeBase64Url(parsed.data); }
      catch { return fail('El fragmento LAN contiene Base64URL inválido.'); }
      const expectedLength = index === activeManifest.chunkCount - 1
        ? activeManifest.byteLength - index * CHUNK_BYTES
        : CHUNK_BYTES;
      if (bytes.length !== expectedLength || receivedBytes + bytes.length > activeManifest.byteLength) {
        bytes.fill(0);
        return fail('La longitud del fragmento LAN no coincide con el manifiesto.');
      }
      try {
        await options.onChunk?.(
          { transferId: activeManifest.transferId, scope: activeManifest.scope,
            byteLength: activeManifest.byteLength, chunkCount: activeManifest.chunkCount, sha256: activeManifest.sha256 },
          { index, data: parsed.data },
        );
      } catch (error) {
        bytes.fill(0);
        close();
        throw error;
      }
      chunks[index] = bytes;
      receivedBytes += bytes.length;
      if (chunks.filter((chunk): chunk is Uint8Array => chunk !== undefined).length === activeManifest.chunkCount) {
        completing = true;
        const bundle = concat(chunks as Uint8Array[], activeManifest.byteLength);
        try {
          if (encodeHash(bundle) !== activeManifest.sha256) return fail('La integridad SHA-256 del paquete LAN no coincide.');
          let value: unknown;
          try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bundle)); }
          catch { return fail('El paquete LAN no contiene JSON UTF-8 válido.'); }
          const result = { transferId: activeManifest.transferId, byteLength: activeManifest.byteLength, sha256: activeManifest.sha256 };
          try {
            await options.onComplete(value, result);
          } catch (error) {
            close();
            throw error;
          }
          close();
        } finally {
          bundle.fill(0);
        }
      }
    },
    close,
  };
}
