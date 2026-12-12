import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as SQLite from 'expo-sqlite';
import type { LanSecureFrame } from './lan-secure-channel';
import type { LanTcpSecureConnection } from './lan-tcp-transport';
import { fromByteArray } from 'base64-js';
import { sha256 } from '@noble/hashes/sha256';
import { createLanDurableTransferEndpoint } from './lan-durable-transfer';
import { beginLanResumableTransfer, persistLanResumableChunk } from './lan-transfer-resume';

const SCOPE = { type: 'EVENT' as const, id: '33333333-3333-4333-8333-333333333333' };
const TRANSFER_ID = '44444444-4444-4444-8444-444444444444';

type Row = {
  transfer_id: string; scope_type: string; scope_id: string; sha256: string;
  byte_length: number; payload_json: string; received_at: string; state: 'STAGED';
};

class MemoryDatabase {
  rows = new Map<string, Row>();
  sessions = new Map<string, Record<string, unknown>>();
  chunks = new Map<string, Record<string, unknown>>();
  async withTransactionAsync(task: () => Promise<void>) { await task(); }
  async runAsync(sql: string, params: unknown[] = []) {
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
      if (!this.chunks.has(key)) this.chunks.set(key, { transfer_id:id, chunk_index:index,
        byte_length:length, sha256, data_base64url:data, created_at:createdAt });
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
    const [id, type, scopeId, sha256, length, payload, receivedAt] = params as [string,string,string,string,number,string,string];
    if (this.rows.has(id)) return { changes: 0 };
    this.rows.set(id, { transfer_id:id, scope_type:type, scope_id:scopeId, sha256,
      byte_length:length, payload_json:payload, received_at:receivedAt, state:'STAGED' });
    return { changes: 1 };
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    if (sql.includes('FROM lan_transfer_sessions')) return (this.sessions.get(String(params[0])) as T | undefined) ?? null;
    if (sql.includes('FROM lan_transfer_chunks')) return (this.chunks.get(String(params[0]) + ':' + String(params[1])) as T | undefined) ?? null;
    return (this.rows.get(String(params[0])) as T | undefined) ?? null;
  }
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (!sql.includes('FROM lan_transfer_chunks')) return [];
    return [...this.chunks.values()].filter(row => row.transfer_id === params[0])
      .sort((a,b) => Number(a.chunk_index) - Number(b.chunk_index))
      .map(row => ({ chunk_index:row.chunk_index } as T));
  }
}

class SenderMemoryDatabase {
  sessions = new Map<string, Record<string, unknown>>();
  chunks = new Map<string, Record<string, unknown>>();
  async withTransactionAsync(task: () => Promise<void>) { await task(); }
  async runAsync(sql: string, params: unknown[] = []) {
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
      if (!this.chunks.has(key)) this.chunks.set(key, { transfer_id:id, chunk_index:index,
        byte_length:length, sha256, data_base64url:data, created_at:createdAt });
      return { changes:1 };
    }
    if (sql.includes('UPDATE lan_transfer_sessions')) {
      const [id,updatedAt,transferId] = params as [string,string,string];
      const session = this.sessions.get(transferId);
      if (session) { session.received_count = [...this.chunks.values()].filter(row => row.transfer_id === id).length; session.updated_at = updatedAt; }
      return { changes:1 };
    }
    throw new Error('Unexpected sender SQL: ' + sql);
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    if (sql.includes('FROM lan_transfer_sessions')) return (this.sessions.get(String(params[0])) as T | undefined) ?? null;
    if (sql.includes('FROM lan_transfer_chunks')) return (this.chunks.get(String(params[0]) + ':' + String(params[1])) as T | undefined) ?? null;
    throw new Error('Unexpected sender query: ' + sql);
  }
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    if (!sql.includes('FROM lan_transfer_chunks')) throw new Error('Unexpected sender list query: ' + sql);
    return [...this.chunks.values()].filter(row => row.transfer_id === params[0])
      .sort((a,b) => Number(a.chunk_index) - Number(b.chunk_index))
      .map(row => ({ chunk_index:row.chunk_index } as T));
  }
}

function frame(type: 'control' | 'sync', payload: Uint8Array): LanSecureFrame {
  return { type, payload: new Uint8Array(payload), from:'11111111-1111-4111-8111-111111111111',
    to:'22222222-2222-4222-8222-222222222222', sequence:0n };
}

function linkedConnections() {
  let left: ReturnType<typeof createLanDurableTransferEndpoint>;
  let right: ReturnType<typeof createLanDurableTransferEndpoint>;
  let dropRightControl = false;
  let leftReceiveChain = Promise.resolve();
  let rightReceiveChain = Promise.resolve();
  const make = (side: 'left' | 'right'): LanTcpSecureConnection => ({
    send(type, payload) {
      if (side === 'right' && type === 'control' && dropRightControl) {
        const controlText = new TextDecoder().decode(payload);
        if (!controlText.includes('MOMENTIA-LAN-RESUME')) return;
      }
      queueMicrotask(() => {
        const target = side === 'left' ? right : left;
        if (side === 'left') {
          rightReceiveChain = rightReceiveChain.then(() => target.receive(frame(type === 'control' ? 'control' : 'sync', payload))).catch(() => {});
        } else {
          leftReceiveChain = leftReceiveChain.then(() => target.receive(frame(type === 'control' ? 'control' : 'sync', payload))).catch(() => {});
        }
      });
    },
    close() {},
  });
  return {
    leftConnection: make('left'),
    rightConnection: make('right'),
    setDropRightControl(value: boolean) { dropRightControl = value; },
    setEndpoints(a: typeof left, b: typeof right) { left = a; right = b; },
  };
}

function bundle() {
  return {
    protocol:'MOMENTIA-LAN-BUNDLE', version:1, scope:SCOPE,
    exportedAt:'2026-12-05T00:00:00.000Z',
    sections:{ spaces:[{id:SCOPE.id,type:'EVENT',status:'active',name:'Evento'}], posts:[], timeline:[], albums:[] },
  };
}


async function seedResumableCopy(
  database: MemoryDatabase | SenderMemoryDatabase,
  value: unknown,
  receivedIndexes: number[],
) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
  const chunkBytes = 180 * 1024;
  const chunkCount = Math.ceil(bytes.length / chunkBytes);
  const manifest = { transferId: TRANSFER_ID, scope: SCOPE, byteLength: bytes.length, chunkCount, sha256: digest };
  const state = await beginLanResumableTransfer(database as unknown as SQLite.SQLiteDatabase, manifest);
  for (let index = 0; index < chunkCount; index += 1) {
    const start = index * chunkBytes;
    const part = bytes.subarray(start, Math.min(bytes.length, start + chunkBytes));
    const data = fromByteArray(part).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
    if (receivedIndexes.includes(index)) {
      await persistLanResumableChunk(database as unknown as SQLite.SQLiteDatabase, TRANSFER_ID, SCOPE, index, data);
    }
  }
  bytes.fill(0);
  return { manifest, chunkCount, initialMissing: state.missingIndexes };
}

test('sender resolves only after receiver persists and returns STORED receipt', async () => {
  const link = linkedConnections();
  const db = new MemoryDatabase();
  const senderDb = new SenderMemoryDatabase();
  const left = createLanDurableTransferEndpoint({ connection:link.leftConnection, scope:SCOPE, timeoutMs:500,
    getDatabase:async () => senderDb as unknown as SQLite.SQLiteDatabase });
  const right = createLanDurableTransferEndpoint({ connection:link.rightConnection, scope:SCOPE,
    timeoutMs:500, getDatabase:async () => db as unknown as SQLite.SQLiteDatabase });
  link.setEndpoints(left, right);
  const result = await left.sendBundle(bundle(), async () => TRANSFER_ID);
  assert.equal(result.receipt, 'STORED');
  assert.equal(result.transferId, TRANSFER_ID);
  assert.equal(db.rows.size, 1);
  assert.equal(senderDb.sessions.get(TRANSFER_ID)?.state, 'RECEIVING');
  assert.ok(senderDb.chunks.size > 0, 'sender persisted its full chunk copy before sending');
  left.close(); right.close();
});

test('lost receipt does not complete sender; retry of same transfer is acknowledged DUPLICATE', async () => {
  const link = linkedConnections();
  const db = new MemoryDatabase();
  const senderDb = new SenderMemoryDatabase();
  const left = createLanDurableTransferEndpoint({ connection:link.leftConnection, scope:SCOPE, timeoutMs:120,
    getDatabase:async () => senderDb as unknown as SQLite.SQLiteDatabase });
  const right = createLanDurableTransferEndpoint({ connection:link.rightConnection, scope:SCOPE,
    timeoutMs:500, getDatabase:async () => db as unknown as SQLite.SQLiteDatabase });
  link.setEndpoints(left, right);
  link.setDropRightControl(true);
  await assert.rejects(left.sendBundle(bundle(), async () => TRANSFER_ID), /No se recibió confirmación/);
  assert.equal(db.rows.size, 1);
  assert.ok(senderDb.chunks.size > 0, 'sender retains its durable chunks after a lost receipt');
  link.setDropRightControl(false);
  const retry = await left.sendBundle(bundle(), async () => TRANSFER_ID);
  assert.equal(retry.receipt, 'DUPLICATE');
  assert.equal(db.rows.size, 1);
  left.close(); right.close();
});


test('reconnect negotiates receiver bitmap and retransmits only missing LAN chunks', async () => {
  const link = linkedConnections();
  const receiverDb = new MemoryDatabase();
  const senderDb = new SenderMemoryDatabase();
  const largeBundle = {
    ...bundle(),
    sections: {
      ...bundle().sections,
      posts: [{ id: '66666666-6666-4666-8666-666666666666', space_id: SCOPE.id, body: 'x'.repeat(220_000) }],
    },
  };
  const seededSender = await seedResumableCopy(senderDb, largeBundle, [0, 1]);
  assert.equal(seededSender.chunkCount, 2);
  await seedResumableCopy(receiverDb, largeBundle, [0]);

  const left = createLanDurableTransferEndpoint({
    connection: link.leftConnection, scope: SCOPE, timeoutMs: 1_000,
    getDatabase: async () => senderDb as unknown as SQLite.SQLiteDatabase,
  });
  const right = createLanDurableTransferEndpoint({
    connection: link.rightConnection, scope: SCOPE, timeoutMs: 1_000,
    getDatabase: async () => receiverDb as unknown as SQLite.SQLiteDatabase,
  });
  link.setEndpoints(left, right);

  const result = await left.resumeBundle(TRANSFER_ID);
  assert.equal(result.receipt, 'STORED');
  assert.equal(result.transferId, TRANSFER_ID);
  assert.equal(receiverDb.rows.size, 1);
  assert.equal(receiverDb.sessions.get(TRANSFER_ID)?.state, 'STAGED');
  assert.equal(receiverDb.chunks.size, 2);
  left.close(); right.close();
});

test('resumed transfer after a lost durable receipt is acknowledged as DUPLICATE', async () => {
  const link = linkedConnections();
  const receiverDb = new MemoryDatabase();
  const senderDb = new SenderMemoryDatabase();
  const value = bundle();
  await seedResumableCopy(senderDb, value, [0]);
  await seedResumableCopy(receiverDb, value, []);
  const left = createLanDurableTransferEndpoint({
    connection: link.leftConnection, scope: SCOPE, timeoutMs: 120,
    getDatabase: async () => senderDb as unknown as SQLite.SQLiteDatabase,
  });
  const right = createLanDurableTransferEndpoint({
    connection: link.rightConnection, scope: SCOPE, timeoutMs: 1_000,
    getDatabase: async () => receiverDb as unknown as SQLite.SQLiteDatabase,
  });
  link.setEndpoints(left, right);
  link.setDropRightControl(true);
  await assert.rejects(left.resumeBundle(TRANSFER_ID), /No se recibió confirmación/);
  assert.equal(receiverDb.rows.size, 1);
  link.setDropRightControl(false);
  const retry = await left.resumeBundle(TRANSFER_ID);
  assert.equal(retry.receipt, 'DUPLICATE');
  assert.equal(receiverDb.rows.size, 1);
  left.close(); right.close();
});
