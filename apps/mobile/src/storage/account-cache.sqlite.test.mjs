import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { clearAccountScopedLocalData, deleteOwnedMediaDraftFiles } from './account-cache.ts';

test('clears account-scoped offline tables and dependent LAN rows', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(`
    CREATE TABLE sync_operations(operation_id TEXT PRIMARY KEY);
    CREATE TABLE couple_journal_entries_cache(space_id TEXT,entry_id TEXT,payload_json TEXT,PRIMARY KEY(space_id,entry_id));
    CREATE TABLE cached_entities(entity_type TEXT,entity_id TEXT,payload_json TEXT,server_version INTEGER,cached_at TEXT,PRIMARY KEY(entity_type,entity_id));
    CREATE TABLE cached_sync_sections(section TEXT PRIMARY KEY,payload_json TEXT,cursor TEXT,generated_at TEXT);
    CREATE TABLE sync_metadata(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
    CREATE TABLE media_drafts(draft_id TEXT PRIMARY KEY);
    CREATE TABLE lan_received_bundles(transfer_id TEXT PRIMARY KEY);
    CREATE TABLE lan_transfer_sessions(transfer_id TEXT PRIMARY KEY);
    CREATE TABLE lan_imported_bundles(transfer_id TEXT PRIMARY KEY);
    CREATE TABLE lan_transfer_chunks(transfer_id TEXT REFERENCES lan_transfer_sessions(transfer_id) ON DELETE CASCADE,chunk_index INTEGER,PRIMARY KEY(transfer_id,chunk_index));
    CREATE TABLE lan_imported_bundle_records(transfer_id TEXT REFERENCES lan_imported_bundles(transfer_id) ON DELETE CASCADE,record_id TEXT);
    INSERT INTO sync_operations VALUES('op-1');
    INSERT INTO couple_journal_entries_cache VALUES('space-1','entry-1','{}');
    INSERT INTO cached_entities VALUES('space','space-1','{}',1,'now');
    INSERT INTO cached_sync_sections VALUES('spaces','[]','1','now');
    INSERT INTO sync_metadata VALUES('cursor','1','now');
    INSERT INTO media_drafts VALUES('draft-1');
    INSERT INTO lan_received_bundles VALUES('received-1');
    INSERT INTO lan_transfer_sessions VALUES('transfer-1');
    INSERT INTO lan_transfer_chunks VALUES('transfer-1',0);
    INSERT INTO lan_imported_bundles VALUES('bundle-1');
    INSERT INTO lan_imported_bundle_records VALUES('bundle-1','record-1');
  `);
  try {
    await clearAccountScopedLocalData({ runAsync: async sql => sqlite.exec(sql) });
    for (const table of ['sync_operations','couple_journal_entries_cache','cached_entities','cached_sync_sections','sync_metadata','media_drafts','lan_received_bundles','lan_transfer_sessions','lan_imported_bundles','lan_transfer_chunks','lan_imported_bundle_records']) {
      const count = sqlite.prepare('SELECT COUNT(*) AS count FROM ' + table).get().count;
      assert.equal(count,0,table);
    }
  } finally {
    sqlite.close();
  }
});

test('deletes only media draft files inside Momentia private directory', async () => {
  const deleted = [];
  await deleteOwnedMediaDraftFiles(
    [
      'file:///app/documents/momentia-media/photo-1.jpg',
      'file:///app/documents/momentia-media/photo-2.jpg',
      'file:///app/documents/momentia-media/../secrets.db',
      'file:///app/documents/momentia-media/subfolder/photo.jpg',
      'file:///app/documents/other/photo.jpg',
      'file:///shared/photo.jpg',
    ],
    'file:///app/documents/',
    async uri => { deleted.push(uri); },
  );
  assert.deepEqual(deleted, [
    'file:///app/documents/momentia-media/photo-1.jpg',
    'file:///app/documents/momentia-media/photo-2.jpg',
  ]);
});

test('does not delete any media files when app storage root is unavailable', async () => {
  let calls = 0;
  await deleteOwnedMediaDraftFiles(['file:///app/documents/momentia-media/photo.jpg'], null, async () => { calls += 1; });
  assert.equal(calls, 0);
});
