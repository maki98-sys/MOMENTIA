import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { clearAccountScopedLocalData } from './account-cache.ts';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(`
    CREATE TABLE sync_operations(operation_id TEXT PRIMARY KEY);
    CREATE TABLE cached_entities(entity_type TEXT,entity_id TEXT,payload_json TEXT,server_version INTEGER,cached_at TEXT,PRIMARY KEY(entity_type,entity_id));
    CREATE TABLE cached_sync_sections(section TEXT PRIMARY KEY,payload_json TEXT,cursor TEXT,generated_at TEXT);
    CREATE TABLE sync_metadata(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
    CREATE TABLE media_drafts(draft_id TEXT PRIMARY KEY);
    CREATE TABLE lan_received_bundles(transfer_id TEXT PRIMARY KEY);
    CREATE TABLE lan_transfer_sessions(transfer_id TEXT PRIMARY KEY);
    CREATE TABLE lan_imported_bundles(transfer_id TEXT PRIMARY KEY);
    CREATE TABLE lan_transfer_chunks(transfer_id TEXT REFERENCES lan_transfer_sessions(transfer_id) ON DELETE CASCADE,chunk_index INTEGER,PRIMARY KEY(transfer_id,chunk_index));
    CREATE TABLE lan_imported_bundle_records(transfer_id TEXT REFERENCES lan_imported_bundles(transfer_id) ON DELETE CASCADE,record_id TEXT);
  `);
  const tables = ['sync_operations','cached_entities','cached_sync_sections','sync_metadata','media_drafts','lan_received_bundles','lan_transfer_sessions','lan_imported_bundles','lan_transfer_chunks','lan_imported_bundle_records'];
  for (const table of tables) {
    if (table === 'lan_transfer_chunks') sqlite.prepare('INSERT INTO lan_transfer_sessions VALUES(?)').run('transfer-1');
    if (table === 'lan_imported_bundle_records') sqlite.prepare('INSERT INTO lan_imported_bundles VALUES(?)').run('bundle-1');
    if (table === 'lan_transfer_chunks') sqlite.prepare('INSERT INTO lan_transfer_chunks VALUES(?,?)').run('transfer-1',0);
    else if (table === 'lan_imported_bundle_records') sqlite.prepare('INSERT INTO lan_imported_bundle_records VALUES(?,?)').run('bundle-1','record-1');
    else if (table === 'lan_transfer_sessions' || table === 'lan_imported_bundles') continue;
    else if (table === 'sync_operations') sqlite.prepare('INSERT INTO sync_operations VALUES(?)').run('op-1');
    else if (table === 'cached_entities') sqlite.prepare('INSERT INTO cached_entities VALUES(?,?,?,?,?)').run('space','space-1','{}',1,'now');
    else if (table === 'cached_sync_sections') sqlite.prepare('INSERT INTO cached_sync_sections VALUES(?,?,?,?)').run('spaces','[]','1','now');
    else if (table === 'sync_metadata') sqlite.prepare('INSERT INTO sync_metadata VALUES(?,?,?)').run('cursor','1','now');
    else if (table === 'media_drafts') sqlite.prepare('INSERT INTO media_drafts VALUES(?)').run('draft-1');
    else if (table === 'lan_received_bundles') sqlite.prepare('INSERT INTO lan_received_bundles VALUES(?)').run('received-1');
  }
  return {
    sqlite,
    db: { runAsync: async sql => sqlite.exec(sql) },
  };
}

test('clears every account-scoped offline table and dependent LAN rows', async () => {
  const f = fixture();
  try {
    await clearAccountScopedLocalData(f.db);
    for (const table of ['sync_operations','cached_entities','cached_sync_sections','sync_metadata','media_drafts','lan_received_bundles','lan_transfer_sessions','lan_imported_bundles','lan_transfer_chunks','lan_imported_bundle_records']) {
      const count = f.sqlite.prepare('SELECT COUNT(*) AS count FROM ' + table).get().count;
      assert.equal(count,0,table);
    }
  } finally {
    f.sqlite.close();
  }
});
