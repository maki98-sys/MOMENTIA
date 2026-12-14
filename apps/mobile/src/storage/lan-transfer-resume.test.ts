import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as SQLite from 'expo-sqlite';
import { fromByteArray } from 'base64-js';
import {
  assembleLanResumableTransfer,
  beginLanResumableTransfer,
  getLanResumableTransferState,
  markLanResumableTransferStaged,
  persistLanResumableChunk,
  readLanResumableChunks,
  listLanResumableSenderTransfers,
} from './lan-transfer-resume';

const SCOPE = { type: 'EVENT' as const, id: '33333333-3333-4333-8333-333333333333' };
const OTHER_SCOPE = { type: 'CIRCLE' as const, id: '55555555-5555-4555-8555-555555555555' };
const TRANSFER_ID = '44444444-4444-4444-8444-444444444444';

class MemoryDatabase {
  sessions = new Map<string, Record<string, unknown>>();
  chunks = new Map<string, Record<string, unknown>>();
  async withTransactionAsync(task: () => Promise<void>) { await task(); }
  async runAsync(sql: string, params: unknown[] = []) {
    if (sql.includes('INSERT OR IGNORE INTO lan_transfer_sessions')) {
      const [id, scopeType, scopeId, byteLength, chunkCount, sha256, createdAt, updatedAt] = params as [string,string,string,number,number,string,string,string];
      if (!this.sessions.has(id)) this.sessions.set(id, {
        transfer_id:id, scope_type:scopeType, scope_id:scopeId, byte_length:byteLength,
        chunk_count:chunkCount, sha256, received_count:0, state:'RECEIVING', created_at:createdAt, updated_at:updatedAt,
      });
      return { changes: 1 };
    }
    if (sql.includes('INSERT OR IGNORE INTO lan_transfer_chunks')) {
      const [id, index, byteLength, sha256, data, createdAt] = params as [string,number,number,string,string,string];
      const key = id + ':' + index;
      if (!this.chunks.has(key)) this.chunks.set(key, {
        transfer_id:id, chunk_index:index, byte_length:byteLength, sha256, data_base64url:data, created_at:createdAt,
      });
      return { changes: 1 };
    }
    if (sql.includes("SET state='STAGED'")) {
      const [updatedAt, id, scopeType, scopeId] = params as [string,string,string,string];
      const session = this.sessions.get(id);
      if (!session || session.scope_type !== scopeType || session.scope_id !== scopeId
        || session.state !== 'RECEIVING' || session.received_count !== session.chunk_count) return { changes: 0 };
      session.state = 'STAGED'; session.updated_at = updatedAt;
      return { changes: 1 };
    }
    if (sql.includes('UPDATE lan_transfer_sessions')) {
      const [id, updatedAt, transferId] = params as [string,string,string];
      const session = this.sessions.get(transferId);
      if (session) { session.received_count = [...this.chunks.values()].filter(row => row.transfer_id === id).length; session.updated_at = updatedAt; }
      return { changes: 1 };
    }
    throw new Error('Unexpected SQL: ' + sql);
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    if (sql.includes('FROM lan_transfer_sessions')) {
      const id = String(params[0]);
      const row = this.sessions.get(id);
      if (!row) return null;
      if (sql.includes('scope_type=?')) {
        if (row.scope_type !== params[1] || row.scope_id !== params[2]) return null;
        if (sql.includes("state='RECEIVING'") && row.state !== 'RECEIVING') return null;
        if (sql.includes("state IN ('RECEIVING','STAGED')") && !['RECEIVING', 'STAGED'].includes(String(row.state))) return null;
      }
      return { ...row } as T;
    }
    if (sql.includes('FROM lan_transfer_chunks')) {
      return (this.chunks.get(String(params[0]) + ':' + String(params[1])) as T | undefined) ?? null;
    }
    throw new Error('Unexpected SQL: ' + sql);
  }
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (!sql.includes('FROM lan_transfer_chunks')) throw new Error('Unexpected SQL: ' + sql);
    return [...this.chunks.values()]
      .filter(row => row.transfer_id === params[0])
      .sort((a,b) => Number(a.chunk_index) - Number(b.chunk_index))
      .map(row => ({ chunk_index:row.chunk_index } as T));
  }
}

function db() { return new MemoryDatabase() as unknown as SQLite.SQLiteDatabase; }

test('persists verified chunks and reports missing indexes after reconnect', async () => {
  const database = db();
  const bytes = new Uint8Array([1,2,3,4,5]);
  const data = fromByteArray(bytes).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  const { sha256 } = await import('@noble/hashes/sha256');
  const digest = fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  const manifest = { transferId:TRANSFER_ID, scope:SCOPE, byteLength:bytes.length, chunkCount:1, sha256:digest };
  const initial = await beginLanResumableTransfer(database, manifest);
  assert.deepEqual(initial.missingIndexes, [0]);
  await assert.rejects(
    persistLanResumableChunk(database, TRANSFER_ID, OTHER_SCOPE, 0, data),
    /No existe una sesión LAN reanudable/,
  );
  await persistLanResumableChunk(database, TRANSFER_ID, SCOPE, 0, data);
  const resumed = await getLanResumableTransferState(database, TRANSFER_ID, SCOPE);
  assert.deepEqual(resumed.receivedIndexes, [0]);
  assert.deepEqual(resumed.missingIndexes, []);
  assert.equal(resumed.session.receivedCount, 1);
  assert.deepEqual(await readLanResumableChunks(database, TRANSFER_ID, SCOPE, [0]), [{ index:0, data }]);
});

test('identical chunk retry is idempotent and conflicting transfer metadata is rejected', async () => {
  const database = db();
  const bytes = new Uint8Array([9,8,7]);
  const data = fromByteArray(bytes).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  const { sha256 } = await import('@noble/hashes/sha256');
  const digest = fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  const manifest = { transferId:TRANSFER_ID, scope:SCOPE, byteLength:bytes.length, chunkCount:1, sha256:digest };
  await beginLanResumableTransfer(database, manifest);
  await persistLanResumableChunk(database, TRANSFER_ID, SCOPE, 0, data);
  await persistLanResumableChunk(database, TRANSFER_ID, SCOPE, 0, data);
  const conflicting = fromByteArray(new Uint8Array([1,1,1])).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  await assert.rejects(persistLanResumableChunk(database, TRANSFER_ID, SCOPE, 0, conflicting), /contenido diferente/);
  assert.equal((await getLanResumableTransferState(database, TRANSFER_ID, SCOPE)).session.receivedCount, 1);
  await assert.rejects(beginLanResumableTransfer(database, { ...manifest, scope:OTHER_SCOPE }), /transferId ya está asociado/);
});

test('rejects invalid indexes, wrong chunk lengths and scope-crossing reads', async () => {
  const database = db();
  const bytes = new Uint8Array([1,2,3]);
  const data = fromByteArray(bytes).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  const { sha256 } = await import('@noble/hashes/sha256');
  const digest = fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  await beginLanResumableTransfer(database, { transferId:TRANSFER_ID, scope:SCOPE, byteLength:3, chunkCount:1, sha256:digest });
  await assert.rejects(persistLanResumableChunk(database, TRANSFER_ID, SCOPE, 1, data), /índice|sesión/);
  await assert.rejects(persistLanResumableChunk(database, TRANSFER_ID, SCOPE, 0, 'A'.repeat(250_000)), /supera el tamaño máximo/);
  await assert.rejects(persistLanResumableChunk(database, TRANSFER_ID, SCOPE, 0, fromByteArray(new Uint8Array([1,2])).replace(/=/g, '')), /longitud/);
  await assert.rejects(readLanResumableChunks(database, TRANSFER_ID, OTHER_SCOPE, [0]), /No existe/);
});


test('assembles complete persisted chunks, verifies the full digest and stages only after acceptance', async () => {
  const database = db() as unknown as MemoryDatabase;
  const bytes = new TextEncoder().encode(JSON.stringify({ protocol: 'MOMENTIA-LAN-BUNDLE', version: 1 }));
  const data = fromByteArray(bytes).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  const { sha256 } = await import('@noble/hashes/sha256');
  const digest = fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  await beginLanResumableTransfer(database as unknown as SQLite.SQLiteDatabase, {
    transferId: TRANSFER_ID, scope: SCOPE, byteLength: bytes.length, chunkCount: 1, sha256: digest,
  });
  await persistLanResumableChunk(database as unknown as SQLite.SQLiteDatabase, TRANSFER_ID, SCOPE, 0, data);
  const assembled = await assembleLanResumableTransfer(
    database as unknown as SQLite.SQLiteDatabase, TRANSFER_ID, SCOPE,
  );
  assert.deepEqual(assembled.value, { protocol: 'MOMENTIA-LAN-BUNDLE', version: 1 });
  assert.deepEqual(assembled.result, { transferId: TRANSFER_ID, byteLength: bytes.length, sha256: digest });
  await markLanResumableTransferStaged(database as unknown as SQLite.SQLiteDatabase, TRANSFER_ID, SCOPE);
  assert.equal(database.sessions.get(TRANSFER_ID)?.state, 'STAGED');
  // Repeating completion after a lost receipt is intentionally idempotent.
  await markLanResumableTransferStaged(database as unknown as SQLite.SQLiteDatabase, TRANSFER_ID, SCOPE);
  await assert.rejects(
    markLanResumableTransferStaged(database as unknown as SQLite.SQLiteDatabase, TRANSFER_ID, OTHER_SCOPE),
    /no está completa o ya fue finalizada/,
  );
});

test('does not assemble incomplete chunks or accept a mismatched full-payload digest', async () => {
  const database = db();
  const bytes = new TextEncoder().encode('{"ok":true}');
  const data = fromByteArray(bytes).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  const { sha256 } = await import('@noble/hashes/sha256');
  const digest = fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  await beginLanResumableTransfer(database, {
    transferId: TRANSFER_ID, scope: SCOPE, byteLength: bytes.length, chunkCount: 1, sha256: digest,
  });
  await assert.rejects(
    assembleLanResumableTransfer(database, TRANSFER_ID, SCOPE),
    /fragmentos pendientes/,
  );
  await persistLanResumableChunk(database, TRANSFER_ID, SCOPE, 0, data);
  const other = 'B'.repeat(43);
  const tamperedDb = db();
  await beginLanResumableTransfer(tamperedDb, {
    transferId: TRANSFER_ID, scope: SCOPE, byteLength: bytes.length, chunkCount: 1, sha256: other,
  });
  await persistLanResumableChunk(tamperedDb, TRANSFER_ID, SCOPE, 0, data);
  await assert.rejects(
    assembleLanResumableTransfer(tamperedDb, TRANSFER_ID, SCOPE),
    /integridad SHA-256/,
  );
});


test('lists only complete sender-side transfers for the exact authorized scope', async () => {
  const rows = [{
    transfer_id: TRANSFER_ID, scope_type: SCOPE.type, scope_id: SCOPE.id,
    byte_length: 4096, chunk_count: 2, sha256: 'A'.repeat(43),
    received_count: 2, state: 'RECEIVING' as const, updated_at: '2026-12-14T00:00:00.000Z',
  }];
  let sql = '';
  let params: unknown[] = [];
  const database = {
    async getAllAsync(query: string, values: unknown[]) { sql = query; params = values; return rows; },
  } as unknown as SQLite.SQLiteDatabase;
  const result = await listLanResumableSenderTransfers(database, SCOPE);
  assert.deepEqual(params, [SCOPE.type, SCOPE.id]);
  assert.match(sql, /s\.received_count=s\.chunk_count/);
  assert.match(sql, /COUNT\(\*\).*lan_transfer_chunks/s);
  assert.deepEqual(result, [{
    transferId: TRANSFER_ID, scope: SCOPE, byteLength: 4096, chunkCount: 2,
    sha256: 'A'.repeat(43), receivedCount: 2, state: 'RECEIVING',
    updatedAt: '2026-12-14T00:00:00.000Z',
  }]);
  await assert.rejects(
    listLanResumableSenderTransfers(database, { type: 'EVENT', id: 'invalid' }),
    /alcance/,
  );
});
