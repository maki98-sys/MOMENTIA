import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as SQLite from 'expo-sqlite';
import type { LanSecureFrame } from './lan-secure-channel';
import type { LanTcpSecureConnection } from './lan-tcp-transport';
import { createLanDurableTransferEndpoint } from './lan-durable-transfer';

const SCOPE = { type: 'EVENT' as const, id: '33333333-3333-4333-8333-333333333333' };
const TRANSFER_ID = '44444444-4444-4444-8444-444444444444';

type Row = {
  transfer_id: string; scope_type: string; scope_id: string; sha256: string;
  byte_length: number; payload_json: string; received_at: string; state: 'STAGED';
};

class MemoryDatabase {
  rows = new Map<string, Row>();
  async withTransactionAsync(task: () => Promise<void>) { await task(); }
  async runAsync(_sql: string, params: unknown[] = []) {
    const [id, type, scopeId, sha256, length, payload, receivedAt] = params as [string,string,string,string,number,string,string];
    if (this.rows.has(id)) return { changes: 0 };
    this.rows.set(id, { transfer_id:id, scope_type:type, scope_id:scopeId, sha256,
      byte_length:length, payload_json:payload, received_at:receivedAt, state:'STAGED' });
    return { changes: 1 };
  }
  async getFirstAsync<T>(_sql: string, params: unknown[] = []): Promise<T | null> {
    return (this.rows.get(String(params[0])) as T | undefined) ?? null;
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
  const make = (side: 'left' | 'right'): LanTcpSecureConnection => ({
    send(type, payload) {
      if (side === 'right' && type === 'control' && dropRightControl) return;
      queueMicrotask(() => {
        const target = side === 'left' ? right : left;
        void target.receive(frame(type === 'control' ? 'control' : 'sync', payload)).catch(() => {});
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

test('sender resolves only after receiver persists and returns STORED receipt', async () => {
  const link = linkedConnections();
  const db = new MemoryDatabase();
  const left = createLanDurableTransferEndpoint({ connection:link.leftConnection, scope:SCOPE, timeoutMs:500 });
  const right = createLanDurableTransferEndpoint({ connection:link.rightConnection, scope:SCOPE,
    timeoutMs:500, getDatabase:async () => db as unknown as SQLite.SQLiteDatabase });
  link.setEndpoints(left, right);
  const result = await left.sendBundle(bundle(), async () => TRANSFER_ID);
  assert.equal(result.receipt, 'STORED');
  assert.equal(result.transferId, TRANSFER_ID);
  assert.equal(db.rows.size, 1);
  left.close(); right.close();
});

test('lost receipt does not complete sender; retry of same transfer is acknowledged DUPLICATE', async () => {
  const link = linkedConnections();
  const db = new MemoryDatabase();
  const left = createLanDurableTransferEndpoint({ connection:link.leftConnection, scope:SCOPE, timeoutMs:120 });
  const right = createLanDurableTransferEndpoint({ connection:link.rightConnection, scope:SCOPE,
    timeoutMs:500, getDatabase:async () => db as unknown as SQLite.SQLiteDatabase });
  link.setEndpoints(left, right);
  link.setDropRightControl(true);
  await assert.rejects(left.sendBundle(bundle(), async () => TRANSFER_ID), /No se recibió confirmación/);
  assert.equal(db.rows.size, 1);
  link.setDropRightControl(false);
  const retry = await left.sendBundle(bundle(), async () => TRANSFER_ID);
  assert.equal(retry.receipt, 'DUPLICATE');
  assert.equal(db.rows.size, 1);
  left.close(); right.close();
});
