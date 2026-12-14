import assert from 'node:assert/strict';
import { sha256 } from '@noble/hashes/sha256';
import { fromByteArray } from 'base64-js';
import { test } from 'node:test';
import type * as SQLite from 'expo-sqlite';
import { createLanTransferInboxReceiver, discardStagedLanBundle, getStagedLanBundle, persistLanReceivedBundle, validatePortableBundle } from './lan-bundle-inbox';
import { sendLanScopedBundle } from './lan-transfer';
import { getLanResumableTransferState } from './lan-transfer-resume';
import type { LanSecureFrame } from './lan-secure-channel';
import type { LanTcpSecureConnection } from './lan-tcp-transport';

const SCOPE = { type: 'EVENT' as const, id: '33333333-3333-4333-8333-333333333333' };
const OTHER_SCOPE = { type: 'EVENT' as const, id: '55555555-5555-4555-8555-555555555555' };
const TRANSFER_ID = '44444444-4444-4444-8444-444444444444';

type StoredRow = {
  transfer_id: string;
  scope_type: string;
  scope_id: string;
  sha256: string;
  byte_length: number;
  payload_json: string;
  received_at: string;
  state: 'STAGED';
};

class MemoryDatabase {
  rows = new Map<string, StoredRow>();
  sessions = new Map<string, Record<string, unknown>>();
  chunks = new Map<string, Record<string, unknown>>();

  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    await task();
  }

  async runAsync(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const [transferId, scopeType, scopeId, hash, byteLength, payloadJson, receivedAt] = params as [
      string, string, string, string, number, string, string,
    ];
    if (sql.includes('INSERT OR IGNORE INTO lan_transfer_sessions')) {
      const [id, scopeType, scopeId, byteLength, chunkCount, sha256, createdAt, updatedAt] = params as [string,string,string,number,number,string,string,string];
      if (!this.sessions.has(id)) this.sessions.set(id, { transfer_id:id, scope_type:scopeType, scope_id:scopeId,
        byte_length:byteLength, chunk_count:chunkCount, sha256, received_count:0, state:'RECEIVING',
        created_at:createdAt, updated_at:updatedAt });
      return { changes:1 };
    }
    if (sql.includes('INSERT OR IGNORE INTO lan_transfer_chunks')) {
      const [id,index,length,sha256,data,createdAt] = params as [string,number,number,string,string,string];
      const key = id + ':' + index;
      if (!this.chunks.has(key)) this.chunks.set(key, { transfer_id:id, chunk_index:index, byte_length:length,
        sha256, data_base64url:data, created_at:createdAt });
      return { changes:1 };
    }
    if (sql.includes("SET state='STAGED'")) {
      const [updatedAt,id,scopeType,scopeId] = params as [string,string,string,string];
      const session = this.sessions.get(id);
      if (!session || session.scope_type !== scopeType || session.scope_id !== scopeId
        || session.state !== 'RECEIVING' || session.received_count !== session.chunk_count) return { changes:0 };
      session.state = 'STAGED'; session.updated_at = updatedAt;
      return { changes:1 };
    }
    if (sql.includes('UPDATE lan_transfer_sessions')) {
      const [id,updatedAt,transferId] = params as [string,string,string];
      const session = this.sessions.get(transferId);
      if (session) { session.received_count = [...this.chunks.values()].filter(row => row.transfer_id === id).length; session.updated_at = updatedAt; }
      return { changes:1 };
    }
    if (sql.includes('DELETE FROM lan_received_bundles')) {
      const existing = this.rows.get(String(transferId));
      if (!existing || existing.scope_type !== scopeType || existing.scope_id !== scopeId || existing.state !== 'STAGED') return { changes: 0 };
      this.rows.delete(String(transferId));
      return { changes: 1 };
    }
    if (this.rows.has(transferId)) return { changes: 0 };
    this.rows.set(transferId, {
      transfer_id: transferId,
      scope_type: scopeType,
      scope_id: scopeId,
      sha256: hash,
      byte_length: byteLength,
      payload_json: payloadJson,
      received_at: receivedAt,
      state: 'STAGED',
    });
    return { changes: 1 };
  }

  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (!sql.includes('FROM lan_transfer_chunks')) return [];
    return [...this.chunks.values()].filter(row => row.transfer_id === params[0])
      .sort((a,b) => Number(a.chunk_index) - Number(b.chunk_index)).map(row => ({ chunk_index:row.chunk_index } as T));
  }

  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    if (sql.includes('FROM lan_transfer_sessions')) {
      const row = this.sessions.get(String(params[0]));
      if (!row || (sql.includes('scope_type=?') && (row.scope_type !== params[1] || row.scope_id !== params[2]))) return null;
      return row as T;
    }
    if (sql.includes('FROM lan_transfer_chunks')) return (this.chunks.get(String(params[0]) + ':' + String(params[1])) as T | undefined) ?? null;
    const row = this.rows.get(String(params[0]));
    if (!row) return null;
    if (sql.includes('scope_type=? AND scope_id=?')
      && (row.scope_type !== params[1] || row.scope_id !== params[2])) return null;
    if (sql.includes("state='STAGED'") && row.state !== 'STAGED') return null;
    return row as T;
  }
}

function portableBundle(scope = SCOPE) {
  return {
    protocol: 'MOMENTIA-LAN-BUNDLE',
    version: 1,
    scope,
    exportedAt: '2026-12-01T12:00:00.000Z',
    sections: {
      spaces: [{
        id: scope.id,
        type: scope.type,
        status: 'active',
        name: 'Evento de prueba',
      }],
      posts: [{ id: '66666666-6666-4666-8666-666666666666', space_id: scope.id, body: 'Hola' }],
      timeline: [],
      albums: [],
    },
  };
}

function mockConnection() {
  const sent: Array<{ type: string; payload: Uint8Array }> = [];
  const connection = {
    send(type: 'control' | 'sync' | 'media', payload: Uint8Array) {
      sent.push({ type, payload: new Uint8Array(payload) });
    },
    close() {},
  } as LanTcpSecureConnection;
  return { connection, sent };
}

function asFrame(payload: Uint8Array): LanSecureFrame {
  return {
    type: 'sync',
    payload,
    from: '11111111-1111-4111-8111-111111111111',
    to: '22222222-2222-4222-8222-222222222222',
    sequence: 0n,
  };
}

function hash(bytes: Uint8Array): string {
  return fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
}

test('accepts deterministic LAN bundles without a volatile export timestamp', () => {
  const bundle = { ...portableBundle() } as Record<string, unknown>;
  delete bundle.exportedAt;
  assert.doesNotThrow(() => validatePortableBundle(bundle, SCOPE));
});

test('receives a scope-bound bundle and persists it to the SQLite inbox', async () => {
  const db = new MemoryDatabase();
  const { connection, sent } = mockConnection();
  const bundle = portableBundle();
  const sentResult = await sendLanScopedBundle(connection, SCOPE, bundle, async () => TRANSFER_ID);
  let storedState: string | undefined;
  const receiver = createLanTransferInboxReceiver({
    scope: SCOPE,
    getDatabase: async () => db as unknown as SQLite.SQLiteDatabase,
    onStored(result) { storedState = result.state; },
  });

  for (const item of sent) await receiver.receive(asFrame(item.payload));

  assert.equal(storedState, 'STORED');
  assert.equal(db.rows.size, 1);
  const row = db.rows.get(TRANSFER_ID);
  assert.ok(row);
  assert.equal(row.scope_type, 'EVENT');
  assert.equal(row.scope_id, SCOPE.id);
  assert.equal(row.sha256, sentResult.sha256);
  assert.equal(row.state, 'STAGED');
  assert.equal(db.sessions.get(TRANSFER_ID)?.state, 'STAGED');
  assert.deepEqual(JSON.parse(row.payload_json), bundle);
});

test('replayed transfer UUID is idempotent and reports duplicate', async () => {
  const db = new MemoryDatabase();
  const bundle = portableBundle();
  const bytes = new TextEncoder().encode(JSON.stringify(bundle));
  const transfer = { transferId: TRANSFER_ID, byteLength: bytes.length, sha256: hash(bytes) };
  const first = await persistLanReceivedBundle(db as unknown as SQLite.SQLiteDatabase, SCOPE, bundle, transfer);
  const second = await persistLanReceivedBundle(db as unknown as SQLite.SQLiteDatabase, SCOPE, bundle, transfer);
  assert.equal(first.state, 'STORED');
  assert.equal(second.state, 'DUPLICATE');
  assert.equal(db.rows.size, 1);
});

test('rejects a bundle containing rows from a different event', async () => {
  const db = new MemoryDatabase();
  const bundle = portableBundle();
  bundle.sections.posts[0].space_id = OTHER_SCOPE.id;
  const bytes = new TextEncoder().encode(JSON.stringify(bundle));
  await assert.rejects(
    persistLanReceivedBundle(db as unknown as SQLite.SQLiteDatabase, SCOPE, bundle, {
      transferId: TRANSFER_ID,
      byteLength: bytes.length,
      sha256: hash(bytes),
    }),
    /fuera del alcance autorizado/,
  );
  assert.equal(db.rows.size, 0);
});

test('rejects transfer UUID reuse with different content', async () => {
  const db = new MemoryDatabase();
  const firstBundle = portableBundle();
  const firstBytes = new TextEncoder().encode(JSON.stringify(firstBundle));
  const transfer = { transferId: TRANSFER_ID, byteLength: firstBytes.length, sha256: hash(firstBytes) };
  await persistLanReceivedBundle(db as unknown as SQLite.SQLiteDatabase, SCOPE, firstBundle, transfer);

  const changedBundle = portableBundle();
  changedBundle.sections.posts[0].body = 'Contenido diferente';
  const changedBytes = new TextEncoder().encode(JSON.stringify(changedBundle));
  await assert.rejects(
    persistLanReceivedBundle(db as unknown as SQLite.SQLiteDatabase, SCOPE, changedBundle, {
      transferId: TRANSFER_ID,
      byteLength: changedBytes.length,
      sha256: hash(changedBytes),
    }),
    /ya existe con contenido diferente/,
  );
  assert.equal(db.rows.size, 1);
});

test('does not accept an album bundle containing unrelated section data', async () => {
  const albumScope = { type: 'ALBUM' as const, id: '77777777-7777-4777-8777-777777777777' };
  const bundle = {
    protocol: 'MOMENTIA-LAN-BUNDLE',
    version: 1,
    scope: albumScope,
    exportedAt: '2026-12-01T12:00:00.000Z',
    sections: {
      albums: [{ album_id: albumScope.id, space_id: SCOPE.id }],
      posts: [{ id: '66666666-6666-4666-8666-666666666666', space_id: SCOPE.id }],
    },
  };
  const bytes = new TextEncoder().encode(JSON.stringify(bundle));
  await assert.rejects(
    persistLanReceivedBundle(new MemoryDatabase() as unknown as SQLite.SQLiteDatabase, albumScope, bundle, {
      transferId: TRANSFER_ID,
      byteLength: bytes.length,
      sha256: hash(bytes),
    }),
    /fuera del alcance autorizado/,
  );
});


test('staged bundle lookup is constrained to the exact resource scope', async () => {
  const db = new MemoryDatabase();
  const bundle = portableBundle();
  const bytes = new TextEncoder().encode(JSON.stringify(bundle));
  await persistLanReceivedBundle(db as unknown as SQLite.SQLiteDatabase, SCOPE, bundle, {
    transferId: TRANSFER_ID, byteLength: bytes.length, sha256: hash(bytes),
  });
  const provider = async () => db as unknown as SQLite.SQLiteDatabase;
  assert.ok(await getStagedLanBundle(TRANSFER_ID, SCOPE, provider));
  assert.equal(await getStagedLanBundle(TRANSFER_ID, OTHER_SCOPE, provider), null);
});

test('discard removes only the staged package in its exact scope', async () => {
  const db = new MemoryDatabase();
  const bundle = portableBundle();
  const bytes = new TextEncoder().encode(JSON.stringify(bundle));
  await persistLanReceivedBundle(db as unknown as SQLite.SQLiteDatabase, SCOPE, bundle, {
    transferId: TRANSFER_ID, byteLength: bytes.length, sha256: hash(bytes),
  });
  const provider = async () => db as unknown as SQLite.SQLiteDatabase;
  assert.equal(await discardStagedLanBundle(TRANSFER_ID, OTHER_SCOPE, provider), false);
  assert.equal(db.rows.size, 1);
  assert.equal(await discardStagedLanBundle(TRANSFER_ID, SCOPE, provider), true);
  assert.equal(db.rows.size, 0);
  assert.equal(await discardStagedLanBundle(TRANSFER_ID, SCOPE, provider), false);
});


test('persists each incoming chunk so an interrupted receiver can report missing indexes', async () => {
  const db = new MemoryDatabase();
  const { connection, sent } = mockConnection();
  const bundle = portableBundle();
  bundle.sections.posts[0].body = 'x'.repeat(200 * 1024);
  const manifest = await sendLanScopedBundle(connection, SCOPE, bundle, async () => TRANSFER_ID);
  assert.equal(sent.length, 3);
  const receiver = createLanTransferInboxReceiver({
    scope: SCOPE,
    getDatabase: async () => db as unknown as SQLite.SQLiteDatabase,
  });
  await receiver.receive(asFrame(sent[0].payload));
  await receiver.receive(asFrame(sent[1].payload));
  receiver.close();
  const state = await getLanResumableTransferState(db as unknown as SQLite.SQLiteDatabase, TRANSFER_ID, SCOPE);
  assert.equal(state.session.byteLength, manifest.byteLength);
  assert.deepEqual(state.receivedIndexes, [0]);
  assert.deepEqual(state.missingIndexes, [1]);
  assert.equal(db.sessions.get(TRANSFER_ID)?.state, 'RECEIVING');
});

test('validates and stores a bounded original photo file inside an authorized event bundle', async () => {
  const db = new MemoryDatabase();
  const photoBytes = Uint8Array.from([1,2,3,4,5,6,7,8]);
  const photoBase64 = fromByteArray(photoBytes);
  const bundle = {
    ...portableBundle(),
    mediaFiles: [{
      fileName: 'momentia-photo.jpg', mimeType: 'image/jpeg', sizeBytes: photoBytes.length,
      sha256: hash(photoBytes), dataBase64: photoBase64, targetAlbumId: null,
    }],
  };
  const bytes = new TextEncoder().encode(JSON.stringify(bundle));
  const stored = await persistLanReceivedBundle(db as unknown as SQLite.SQLiteDatabase, SCOPE, bundle, {
    transferId: TRANSFER_ID, byteLength: bytes.length, sha256: hash(bytes),
  });
  assert.equal(stored.state, 'STORED');
  const persisted = JSON.parse(db.rows.get(TRANSFER_ID)!.payload_json);
  assert.equal(persisted.mediaFiles[0].sha256, hash(photoBytes));
});

test('rejects a photo whose target album is outside the authenticated event scope', () => {
  const photoBytes = Uint8Array.from([1,2,3]);
  const bundle = {
    ...portableBundle(),
    mediaFiles: [{
      fileName: 'private.jpg', mimeType: 'image/jpeg', sizeBytes: photoBytes.length,
      sha256: hash(photoBytes), dataBase64: fromByteArray(photoBytes), targetAlbumId: OTHER_SCOPE.id,
    }],
  };
  assert.throws(() => validatePortableBundle(bundle, SCOPE), /fotografía inválida/);
});

test('rejects photo bytes that do not match their declared SHA-256', () => {
  const photoBytes = Uint8Array.from([1,2,3]);
  const bundle = {
    ...portableBundle(),
    mediaFiles: [{
      fileName: 'photo.jpg', mimeType: 'image/jpeg', sizeBytes: photoBytes.length,
      sha256: 'a'.repeat(43), dataBase64: fromByteArray(photoBytes), targetAlbumId: null,
    }],
  };
  assert.throws(() => validatePortableBundle(bundle, SCOPE), /fotografía inválida/);
});
