import { sha256 } from '@noble/hashes/sha256';
import { fromByteArray, toByteArray } from 'base64-js';
import type * as SQLite from 'expo-sqlite';
import type { LanAuthorizationScope } from './lan-authenticated-connection';

const MAX_TRANSFER_BYTES = 8 * 1024 * 1024;
const CHUNK_BYTES = 180 * 1024;
const MAX_CHUNKS = Math.ceil(MAX_TRANSFER_BYTES / CHUNK_BYTES);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const MAX_CHUNK_BASE64URL_CHARS = Math.ceil(CHUNK_BYTES * 4 / 3);

export type LanResumeManifest = {
  transferId: string;
  scope: LanAuthorizationScope;
  byteLength: number;
  chunkCount: number;
  sha256: string;
};

export type LanResumeSession = LanResumeManifest & {
  receivedCount: number;
  state: 'RECEIVING' | 'STAGED';
  updatedAt: string;
};

export type LanResumeState = {
  session: LanResumeSession;
  receivedIndexes: number[];
  missingIndexes: number[];
};

function validScope(scope: LanAuthorizationScope): boolean {
  return ['EVENT', 'CIRCLE', 'ALBUM'].includes(scope.type) && UUID.test(scope.id);
}

function decodeChunk(value: string): Uint8Array {
  if (!value || value.length > MAX_CHUNK_BASE64URL_CHARS || !BASE64URL.test(value)) {
    throw new Error('El fragmento LAN no tiene formato Base64URL o supera el tamaño máximo.');
  }
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  return toByteArray(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
}

function encodeHash(bytes: Uint8Array): string {
  return fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
}

function validateManifest(value: LanResumeManifest): void {
  if (!UUID.test(value.transferId) || !validScope(value.scope)
    || !Number.isSafeInteger(value.byteLength) || value.byteLength < 1 || value.byteLength > MAX_TRANSFER_BYTES
    || !Number.isSafeInteger(value.chunkCount) || value.chunkCount < 1 || value.chunkCount > MAX_CHUNKS
    || value.chunkCount !== Math.ceil(value.byteLength / CHUNK_BYTES)
    || !HASH.test(value.sha256)) {
    throw new Error('El manifiesto de reanudación LAN contiene metadatos inválidos.');
  }
}

/** Creates a resumable session or safely reuses the exact same transfer identity. */
export async function beginLanResumableTransfer(
  db: SQLite.SQLiteDatabase,
  manifest: LanResumeManifest,
): Promise<LanResumeState> {
  validateManifest(manifest);
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `INSERT OR IGNORE INTO lan_transfer_sessions(
        transfer_id,scope_type,scope_id,byte_length,chunk_count,sha256,received_count,state,created_at,updated_at
      ) VALUES(?,?,?,?,?,?,0,'RECEIVING',?,?)`,
      [manifest.transferId, manifest.scope.type, manifest.scope.id, manifest.byteLength,
        manifest.chunkCount, manifest.sha256, now, now],
    );
    const existing = await db.getFirstAsync<{
      scope_type: string; scope_id: string; byte_length: number; chunk_count: number; sha256: string; state: string;
    }>(
      'SELECT scope_type,scope_id,byte_length,chunk_count,sha256,state FROM lan_transfer_sessions WHERE transfer_id=?',
      [manifest.transferId],
    );
    if (!existing || existing.scope_type !== manifest.scope.type || existing.scope_id !== manifest.scope.id
      || existing.byte_length !== manifest.byteLength || existing.chunk_count !== manifest.chunkCount
      || existing.sha256 !== manifest.sha256 || !['RECEIVING', 'STAGED'].includes(existing.state)) {
      throw new Error('El transferId ya está asociado a otro paquete o ya fue cerrado.');
    }
  });
  return getLanResumableTransferState(db, manifest.transferId, manifest.scope);
}

/** Stores each verified chunk durably; repeating identical chunks is idempotent. */
export async function persistLanResumableChunk(
  db: SQLite.SQLiteDatabase,
  transferId: string,
  scope: LanAuthorizationScope,
  index: number,
  base64UrlData: string,
): Promise<LanResumeState> {
  if (!UUID.test(transferId) || !validScope(scope)
    || !Number.isSafeInteger(index) || index < 0) {
    throw new Error('El índice o identificador del fragmento LAN no es válido.');
  }
  const bytes = decodeChunk(base64UrlData);
  try {
    const existingSession = await db.getFirstAsync<{
      scope_type: LanAuthorizationScope['type']; scope_id: string; byte_length: number;
      chunk_count: number; state: string;
    }>(
      `SELECT scope_type,scope_id,byte_length,chunk_count,state
       FROM lan_transfer_sessions WHERE transfer_id=? AND scope_type=? AND scope_id=?`,
      [transferId, scope.type, scope.id],
    );
    if (!existingSession || !['RECEIVING', 'STAGED'].includes(existingSession.state) || index >= existingSession.chunk_count) {
      throw new Error('No existe una sesión LAN reanudable para este fragmento.');
    }
    const expectedLength = index === existingSession.chunk_count - 1
      ? existingSession.byte_length - index * CHUNK_BYTES : CHUNK_BYTES;
    if (bytes.length !== expectedLength) throw new Error('La longitud del fragmento LAN no coincide con el manifiesto.');
    const chunkHash = encodeHash(bytes);
    if (existingSession.state === 'STAGED') {
      const stored = await db.getFirstAsync<{ byte_length: number; sha256: string; data_base64url: string }>(
        'SELECT byte_length,sha256,data_base64url FROM lan_transfer_chunks WHERE transfer_id=? AND chunk_index=?',
        [transferId, index],
      );
      if (!stored || stored.byte_length !== bytes.length || stored.sha256 !== chunkHash
        || stored.data_base64url !== base64UrlData) {
        throw new Error('La transferencia LAN finalizada no admite fragmentos nuevos o diferentes.');
      }
      return getLanResumableTransferState(db, transferId, scope);
    }
    await db.withTransactionAsync(async () => {
      await db.runAsync(
        `INSERT OR IGNORE INTO lan_transfer_chunks(transfer_id,chunk_index,byte_length,sha256,data_base64url,created_at)
         VALUES(?,?,?,?,?,?)`,
        [transferId, index, bytes.length, chunkHash, base64UrlData, new Date().toISOString()],
      );
      const stored = await db.getFirstAsync<{ byte_length: number; sha256: string; data_base64url: string }>(
        'SELECT byte_length,sha256,data_base64url FROM lan_transfer_chunks WHERE transfer_id=? AND chunk_index=?',
        [transferId, index],
      );
      if (!stored || stored.byte_length !== bytes.length || stored.sha256 !== chunkHash
        || stored.data_base64url !== base64UrlData) {
        throw new Error('El índice de fragmento ya existe con contenido diferente.');
      }
      await db.runAsync(
        `UPDATE lan_transfer_sessions SET received_count=(
          SELECT COUNT(*) FROM lan_transfer_chunks WHERE transfer_id=?
        ),updated_at=? WHERE transfer_id=? AND state='RECEIVING'`,
        [transferId, new Date().toISOString(), transferId],
      );
    });
    return getLanResumableTransferState(db, transferId, scope);
  } finally {
    bytes.fill(0);
  }
}

/** Returns received and missing chunk indexes so a reconnect can request only gaps. */
export async function getLanResumableTransferState(
  db: SQLite.SQLiteDatabase,
  transferId: string,
  scope: LanAuthorizationScope,
): Promise<LanResumeState> {
  if (!UUID.test(transferId) || !validScope(scope)) throw new Error('La consulta de reanudación LAN no es válida.');
  const session = await db.getFirstAsync<{
    transfer_id: string; scope_type: LanAuthorizationScope['type']; scope_id: string;
    byte_length: number; chunk_count: number; sha256: string; received_count: number; state: 'RECEIVING' | 'STAGED'; updated_at: string;
  }>(
    `SELECT transfer_id,scope_type,scope_id,byte_length,chunk_count,sha256,received_count,state,updated_at
     FROM lan_transfer_sessions WHERE transfer_id=? AND scope_type=? AND scope_id=? AND state IN ('RECEIVING','STAGED')`,
    [transferId, scope.type, scope.id],
  );
  if (!session) throw new Error('No existe una transferencia LAN pendiente para este alcance.');
  const rows = await db.getAllAsync<{ chunk_index: number }>(
    'SELECT chunk_index FROM lan_transfer_chunks WHERE transfer_id=? ORDER BY chunk_index',
    [transferId],
  );
  const receivedIndexes = rows.map(row => row.chunk_index);
  const received = new Set(receivedIndexes);
  const missingIndexes = Array.from({ length: session.chunk_count }, (_, index) => index).filter(index => !received.has(index));
  return {
    session: {
      transferId: session.transfer_id,
      scope: { type: session.scope_type, id: session.scope_id },
      byteLength: session.byte_length,
      chunkCount: session.chunk_count,
      sha256: session.sha256,
      receivedCount: session.received_count,
      state: session.state,
      updatedAt: session.updated_at,
    },
    receivedIndexes,
    missingIndexes,
  };
}

/** Reads only requested chunks after exact transfer and scope validation. */
export async function readLanResumableChunks(
  db: SQLite.SQLiteDatabase,
  transferId: string,
  scope: LanAuthorizationScope,
  indexes: number[],
): Promise<Array<{ index: number; data: string }>> {
  const state = await getLanResumableTransferState(db, transferId, scope);
  if (indexes.some(index => !Number.isSafeInteger(index) || index < 0 || index >= state.session.chunkCount)) {
    throw new Error('La solicitud de fragmentos LAN contiene índices inválidos.');
  }
  const output: Array<{ index: number; data: string }> = [];
  for (const index of [...new Set(indexes)].sort((a, b) => a - b)) {
    const row = await db.getFirstAsync<{ data_base64url: string }>(
      'SELECT data_base64url FROM lan_transfer_chunks WHERE transfer_id=? AND chunk_index=?',
      [transferId, index],
    );
    if (!row) throw new Error(`El fragmento LAN ${index} no está disponible para retransmisión.`);
    output.push({ index, data: row.data_base64url });
  }
  return output;
}


/** Reassembles a complete durable transfer and verifies the whole-payload digest. */
export async function assembleLanResumableTransfer(
  db: SQLite.SQLiteDatabase,
  transferId: string,
  scope: LanAuthorizationScope,
): Promise<{ value: unknown; result: { transferId: string; byteLength: number; sha256: string } }> {
  const state = await getLanResumableTransferState(db, transferId, scope);
  if (state.missingIndexes.length !== 0) {
    throw new Error('La transferencia LAN todavía contiene fragmentos pendientes.');
  }
  const stored = await readLanResumableChunks(
    db, transferId, scope, state.receivedIndexes,
  );
  const parts = stored.map(item => decodeChunk(item.data));
  const bytes = new Uint8Array(state.session.byteLength);
  let offset = 0;
  try {
    for (const part of parts) {
      if (offset + part.length > bytes.length) {
        throw new Error('Los fragmentos LAN exceden el tamaño declarado.');
      }
      bytes.set(part, offset);
      offset += part.length;
    }
    if (offset !== state.session.byteLength || encodeHash(bytes) !== state.session.sha256) {
      throw new Error('La integridad SHA-256 del paquete LAN reanudado no coincide.');
    }
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new Error('El paquete LAN reanudado no contiene JSON UTF-8 válido.');
    }
    return {
      value,
      result: {
        transferId: state.session.transferId,
        byteLength: state.session.byteLength,
        sha256: state.session.sha256,
      },
    };
  } finally {
    bytes.fill(0);
    for (const part of parts) part.fill(0);
  }
}

/** Marks a receiver session staged only after its bundle has been durably accepted. */
export async function markLanResumableTransferStaged(
  db: SQLite.SQLiteDatabase,
  transferId: string,
  scope: LanAuthorizationScope,
): Promise<void> {
  if (!UUID.test(transferId) || !validScope(scope)) {
    throw new Error('La transición de estado de la transferencia LAN no es válida.');
  }
  const result = await db.runAsync(
    `UPDATE lan_transfer_sessions SET state='STAGED',updated_at=?
     WHERE transfer_id=? AND scope_type=? AND scope_id=?
       AND state='RECEIVING' AND received_count=chunk_count`,
    [new Date().toISOString(), transferId, scope.type, scope.id],
  );
  if (result.changes !== 1) {
    const existing = await db.getFirstAsync<{ state: string; scope_type: string; scope_id: string }>(
      'SELECT state,scope_type,scope_id FROM lan_transfer_sessions WHERE transfer_id=?',
      [transferId],
    );
    if (!existing || existing.state !== 'STAGED'
      || existing.scope_type !== scope.type || existing.scope_id !== scope.id) {
      throw new Error('La transferencia LAN no está completa o ya fue finalizada.');
    }
  }
}


/** Lists sender-side transfers whose complete verified chunk set is still available locally. */
export async function listLanResumableSenderTransfers(
  db: SQLite.SQLiteDatabase,
  scope: LanAuthorizationScope,
): Promise<LanResumeSession[]> {
  if (!validScope(scope)) throw new Error('El alcance de consulta LAN no es válido.');
  const rows = await db.getAllAsync<{
    transfer_id: string; scope_type: LanAuthorizationScope['type']; scope_id: string;
    byte_length: number; chunk_count: number; sha256: string; received_count: number;
    state: 'RECEIVING' | 'STAGED'; updated_at: string;
  }>(
    `SELECT s.transfer_id,s.scope_type,s.scope_id,s.byte_length,s.chunk_count,s.sha256,
            s.received_count,s.state,s.updated_at
     FROM lan_transfer_sessions s
     WHERE s.scope_type=? AND s.scope_id=? AND s.state='RECEIVING'
       AND s.received_count=s.chunk_count
       AND (SELECT COUNT(*) FROM lan_transfer_chunks c WHERE c.transfer_id=s.transfer_id)=s.chunk_count
     ORDER BY s.updated_at DESC
     LIMIT 20`,
    [scope.type, scope.id],
  );
  return rows.map(row => ({
    transferId: row.transfer_id,
    scope: { type: row.scope_type, id: row.scope_id },
    byteLength: row.byte_length,
    chunkCount: row.chunk_count,
    sha256: row.sha256,
    receivedCount: row.received_count,
    state: row.state,
    updatedAt: row.updated_at,
  }));
}
