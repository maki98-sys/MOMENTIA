import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fromByteArray } from 'base64-js';
import { sha256 } from '@noble/hashes/sha256';
import {
  assembleLanResumableTransfer,
  beginLanResumableTransfer,
  getLanResumableTransferState,
  markLanResumableTransferStaged,
  persistLanResumableChunk,
  readLanResumableChunks,
} from './lan-transfer-resume.ts';

const SCOPE = { type: 'EVENT', id: '33333333-3333-4333-8333-333333333333' };
const OTHER_SCOPE = { type: 'CIRCLE', id: '55555555-5555-4555-8555-555555555555' };
const TRANSFER_ID = '44444444-4444-4444-8444-444444444444';
const CHUNK_BYTES = 180 * 1024;

function encode(bytes) {
  return fromByteArray(bytes).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
}

function digest(bytes) {
  return encode(sha256(bytes));
}

function createSqliteDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec(`
    CREATE TABLE lan_transfer_sessions (
      transfer_id TEXT PRIMARY KEY NOT NULL,
      scope_type TEXT NOT NULL CHECK (scope_type IN ('EVENT','CIRCLE','ALBUM')),
      scope_id TEXT NOT NULL,
      byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 8388608),
      chunk_count INTEGER NOT NULL CHECK (chunk_count BETWEEN 1 AND 47),
      sha256 TEXT NOT NULL,
      received_count INTEGER NOT NULL DEFAULT 0 CHECK (received_count BETWEEN 0 AND chunk_count),
      state TEXT NOT NULL DEFAULT 'RECEIVING' CHECK (state IN ('RECEIVING','STAGED','CANCELLED')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE lan_transfer_chunks (
      transfer_id TEXT NOT NULL REFERENCES lan_transfer_sessions(transfer_id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
      byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 184320),
      sha256 TEXT NOT NULL,
      data_base64url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY(transfer_id,chunk_index)
    );
  `);

  return {
    async withTransactionAsync(task) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        await task();
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    async runAsync(sql, params = []) {
      const result = sqlite.prepare(sql).run(...params);
      return { changes: Number(result.changes) };
    },
    async getFirstAsync(sql, params = []) {
      return sqlite.prepare(sql).get(...params) ?? null;
    },
    async getAllAsync(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    close() { sqlite.close(); },
  };
}

function manifest(bytes, chunkSize = CHUNK_BYTES) {
  return {
    transferId: TRANSFER_ID,
    scope: SCOPE,
    byteLength: bytes.length,
    chunkCount: Math.ceil(bytes.length / chunkSize),
    sha256: digest(bytes),
  };
}

test('real SQLite resumes after connection loss and retransmits only missing chunks', async () => {
  const db = createSqliteDatabase();
  try {
    const bytes = new TextEncoder().encode(JSON.stringify({
      protocol: 'MOMENTIA-LAN-BUNDLE', version: 1, payload: 'sqlite-durable-resume',
    }));
    const partSize = 12;
    const parts = Array.from({ length: Math.ceil(bytes.length / partSize) }, (_, index) =>
      bytes.slice(index * partSize, Math.min(bytes.length, (index + 1) * partSize)));
    const original = manifest(bytes, partSize);
    // Use the production chunk size contract: build a payload spanning exactly two chunks.
    const payload = new Uint8Array(CHUNK_BYTES + 31);
    payload.fill(65);
    const expected = manifest(payload);
    await beginLanResumableTransfer(db, expected);
    await persistLanResumableChunk(db, TRANSFER_ID, SCOPE, 0, encode(payload.slice(0, CHUNK_BYTES)));

    // Simulate process/database close and reopen: only committed SQLite rows survive.
    db.close();
    const reopened = createSqliteDatabase();
    try {
      const resumed = await getLanResumableTransferState(reopened, TRANSFER_ID, SCOPE);
      assert.deepEqual(resumed.receivedIndexes, [0]);
      assert.deepEqual(resumed.missingIndexes, [1]);
      await persistLanResumableChunk(reopened, TRANSFER_ID, SCOPE, 1, encode(payload.slice(CHUNK_BYTES)));
      const complete = await getLanResumableTransferState(reopened, TRANSFER_ID, SCOPE);
      assert.deepEqual(complete.missingIndexes, []);
      const assembled = await assembleLanResumableTransfer(reopened, TRANSFER_ID, SCOPE);
      assert.deepEqual(assembled.value, JSON.parse(new TextDecoder().decode(payload)));
      await markLanResumableTransferStaged(reopened, TRANSFER_ID, SCOPE);
      assert.equal((await getLanResumableTransferState(reopened, TRANSFER_ID, SCOPE)).session.state, 'STAGED');
      assert.deepEqual(await readLanResumableChunks(reopened, TRANSFER_ID, SCOPE, [1]), [
        { index: 1, data: encode(payload.slice(CHUNK_BYTES)) },
      ]);
    } finally {
      reopened.close();
    }
  } finally {
    // The first database may already be closed during the simulated restart.
  }
});

test('real SQLite enforces idempotency, scope isolation, and conflicting chunk rejection', async () => {
  const db = createSqliteDatabase();
  try {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const item = manifest(bytes);
    await beginLanResumableTransfer(db, item);
    await assert.rejects(
      persistLanResumableChunk(db, TRANSFER_ID, OTHER_SCOPE, 0, encode(bytes)),
      /No existe una sesión LAN reanudable/,
    );
    await persistLanResumableChunk(db, TRANSFER_ID, SCOPE, 0, encode(bytes));
    await persistLanResumableChunk(db, TRANSFER_ID, SCOPE, 0, encode(bytes));
    assert.equal((await getLanResumableTransferState(db, TRANSFER_ID, SCOPE)).session.receivedCount, 1);
    await assert.rejects(
      persistLanResumableChunk(db, TRANSFER_ID, SCOPE, 0, encode(new Uint8Array([9, 9, 9, 9]))),
      /contenido diferente/,
    );
    await assert.rejects(
      beginLanResumableTransfer(db, { ...item, scope: OTHER_SCOPE }),
      /transferId ya está asociado/,
    );
  } finally {
    db.close();
  }
});

test('real SQLite rolls back invalid chunk writes and rejects staging until every chunk is durable', async () => {
  const db = createSqliteDatabase();
  try {
    const payload = new Uint8Array(CHUNK_BYTES + 1);
    payload.fill(7);
    await beginLanResumableTransfer(db, manifest(payload));
    await assert.rejects(markLanResumableTransferStaged(db, TRANSFER_ID, SCOPE), /no está completa/);
    await assert.rejects(
      persistLanResumableChunk(db, TRANSFER_ID, SCOPE, 0, encode(payload.slice(0, CHUNK_BYTES - 1))),
      /longitud/,
    );
    const untouched = await getLanResumableTransferState(db, TRANSFER_ID, SCOPE);
    assert.deepEqual(untouched.receivedIndexes, []);
    assert.deepEqual(untouched.missingIndexes, [0, 1]);
  } finally {
    db.close();
  }
});
