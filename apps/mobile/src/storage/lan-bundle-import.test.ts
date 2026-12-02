import assert from 'node:assert/strict';
import { sha256 } from '@noble/hashes/sha256';
import { fromByteArray } from 'base64-js';
import { test } from 'node:test';
import type * as SQLite from 'expo-sqlite';
import {
  getImportedLanBundleRecords,
  importStagedLanBundle,
} from './lan-bundle-import';
import type { LanBundleInboxRecord } from './lan-bundle-inbox';

const SCOPE = { type: 'EVENT' as const, id: '33333333-3333-4333-8333-333333333333' };
const OTHER_SCOPE = { type: 'EVENT' as const, id: '55555555-5555-4555-8555-555555555555' };
const TRANSFER_ID = '44444444-4444-4444-8444-444444444444';

type ImportedBundle = {
  transfer_id: string;
  scope_type: string;
  scope_id: string;
  sha256: string;
  byte_length: number;
  imported_at: string;
  record_count: number;
  section_counts_json: string;
};
type ImportedRecord = {
  transfer_id: string;
  scope_type: string;
  scope_id: string;
  section: string;
  row_index: number;
  record_id: string | null;
  payload_json: string;
};

class MemoryDatabase {
  staged = new Map<string, LanBundleInboxRecord>();
  imported = new Map<string, ImportedBundle>();
  records: ImportedRecord[] = [];

  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    await task();
  }

  async runAsync(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    if (sql.includes('INSERT INTO lan_imported_bundles')) {
      const [transfer_id,scope_type,scope_id,sha256,byte_length,imported_at,record_count,section_counts_json] = params as [
        string,string,string,string,number,string,number,string,
      ];
      if (this.imported.has(transfer_id)) throw new Error('duplicate transfer');
      this.imported.set(transfer_id,{transfer_id,scope_type,scope_id,sha256,byte_length,imported_at,record_count,section_counts_json});
      return { changes: 1 };
    }
    if (sql.includes('INSERT INTO lan_imported_bundle_records')) {
      const [transfer_id,scope_type,scope_id,section,row_index,record_id,payload_json] = params as [
        string,string,string,string,number,string|null,string,
      ];
      this.records.push({transfer_id,scope_type,scope_id,section,row_index,record_id,payload_json});
      return { changes: 1 };
    }
    if (sql.includes('DELETE FROM lan_received_bundles')) {
      const [transferId,scopeType,scopeId] = params as [string,string,string];
      const row = this.staged.get(transferId);
      if (!row || row.scope_type !== scopeType || row.scope_id !== scopeId || row.state !== 'STAGED') return { changes: 0 };
      this.staged.delete(transferId);
      return { changes: 1 };
    }
    throw new Error('Unexpected SQL in test: ' + sql);
  }

  async getFirstAsync<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    const transferId = String(params[0]);
    if (sql.includes('FROM lan_imported_bundles')) {
      return (this.imported.get(transferId) as T | undefined) ?? null;
    }
    if (sql.includes('FROM lan_received_bundles')) {
      const row = this.staged.get(transferId);
      if (!row || row.scope_type !== params[1] || row.scope_id !== params[2] || row.state !== 'STAGED') return null;
      return row as T;
    }
    return null;
  }

  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const [transferId,scopeType,scopeId] = params as [string,string,string];
    if (!sql.includes('FROM lan_imported_bundle_records')) throw new Error('Unexpected SQL in test: ' + sql);
    return this.records
      .filter(row => row.transfer_id === transferId && row.scope_type === scopeType && row.scope_id === scopeId)
      .sort((a,b) => a.section.localeCompare(b.section) || a.row_index - b.row_index) as T[];
  }
}

function bundle() {
  return {
    protocol: 'MOMENTIA-LAN-BUNDLE',
    version: 1,
    scope: SCOPE,
    exportedAt: '2026-12-01T12:00:00.000Z',
    sections: {
      spaces: [{ id: SCOPE.id, type: 'EVENT', status: 'active', name: 'Evento compartido' }],
      posts: [{ id: '66666666-6666-4666-8666-666666666666', space_id: SCOPE.id, body: 'Hola' }],
      timeline: [],
      albums: [],
    },
  };
}

function digest(payload: string): { byteLength: number; sha256: string } {
  const bytes = new TextEncoder().encode(payload);
  return {
    byteLength: bytes.length,
    sha256: fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_'),
  };
}

function stage(db: MemoryDatabase, value = bundle(), transferId = TRANSFER_ID, overrideHash?: string) {
  const payload_json = JSON.stringify(value);
  const hash = digest(payload_json);
  db.staged.set(transferId, {
    transfer_id: transferId,
    scope_type: SCOPE.type,
    scope_id: SCOPE.id,
    sha256: overrideHash ?? hash.sha256,
    byte_length: hash.byteLength,
    payload_json,
    received_at: '2026-12-01T12:01:00.000Z',
    state: 'STAGED',
  });
}

test('imports verified records into isolated LAN storage and consumes the staged item', async () => {
  const db = new MemoryDatabase();
  stage(db);
  const provider = async () => db as unknown as SQLite.SQLiteDatabase;

  const result = await importStagedLanBundle(TRANSFER_ID,SCOPE,provider);
  assert.equal(result.state,'IMPORTED');
  assert.equal(result.recordCount,2);
  assert.deepEqual(result.sectionCounts,{spaces:1,posts:1,timeline:0,albums:0});
  assert.equal(db.staged.size,0);
  assert.equal(db.imported.size,1);
  assert.equal(db.records.length,2);
  const records = await getImportedLanBundleRecords(TRANSFER_ID,SCOPE,provider);
  assert.equal(records.length,2);
  assert.equal(JSON.parse(records.find(row => row.section === 'posts')!.payload_json).body,'Hola');
});

test('repeated import is idempotent and does not duplicate records', async () => {
  const db = new MemoryDatabase();
  stage(db);
  const provider = async () => db as unknown as SQLite.SQLiteDatabase;
  const first = await importStagedLanBundle(TRANSFER_ID,SCOPE,provider);
  const second = await importStagedLanBundle(TRANSFER_ID,SCOPE,provider);
  assert.equal(first.state,'IMPORTED');
  assert.equal(second.state,'DUPLICATE');
  assert.equal(db.records.length,2);
});

test('cannot import a staged bundle through a different resource scope', async () => {
  const db = new MemoryDatabase();
  stage(db);
  const provider = async () => db as unknown as SQLite.SQLiteDatabase;
  await assert.rejects(importStagedLanBundle(TRANSFER_ID,OTHER_SCOPE,provider),/No existe un paquete pendiente/);
  assert.equal(db.staged.size,1);
  assert.equal(db.imported.size,0);
});

test('rejects corrupted staged content and leaves it quarantined', async () => {
  const db = new MemoryDatabase();
  stage(db,bundle(),TRANSFER_ID,'A'.repeat(43));
  const provider = async () => db as unknown as SQLite.SQLiteDatabase;
  await assert.rejects(importStagedLanBundle(TRANSFER_ID,SCOPE,provider),/integridad del paquete cambió/);
  assert.equal(db.staged.size,1);
  assert.equal(db.imported.size,0);
  assert.equal(db.records.length,0);
});

test('does not import records from another scope embedded in the bundle', async () => {
  const db = new MemoryDatabase();
  const value = bundle();
  value.sections.posts[0].space_id = OTHER_SCOPE.id;
  stage(db,value);
  const provider = async () => db as unknown as SQLite.SQLiteDatabase;
  await assert.rejects(importStagedLanBundle(TRANSFER_ID,SCOPE,provider),/fuera del alcance autorizado/);
  assert.equal(db.staged.size,1);
  assert.equal(db.imported.size,0);
});
