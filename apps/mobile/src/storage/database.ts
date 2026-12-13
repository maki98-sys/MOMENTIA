import * as SQLite from 'expo-sqlite';
import * as FileSystem from 'expo-file-system/legacy';
import { clearAccountScopedLocalData as clearAccountCache, deleteOwnedMediaDraftFiles } from './account-cache';

const DATABASE_NAME = 'momentia.db';
let databasePromise: Promise<SQLite.SQLiteDatabase> | undefined;

export function getLocalDatabase() {
  if (!databasePromise) {
    databasePromise = SQLite.openDatabaseAsync(DATABASE_NAME).then(async db => {
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS sync_operations (
          operation_id TEXT PRIMARY KEY NOT NULL,
          entity_id TEXT NOT NULL,
          operation_type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          payload_version INTEGER NOT NULL DEFAULT 1,
          state TEXT NOT NULL CHECK (state IN (
            'LOCAL_ONLY','QUEUED','UPLOADING','SERVER_PROCESSING',
            'SYNCED','FAILED_RETRYABLE','FAILED_PERMANENT','CANCELLED'
          )),
          attempt_count INTEGER NOT NULL DEFAULT 0,
          next_retry_at TEXT,
          dependency_ids_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sync_operations_ready_idx
          ON sync_operations(state, next_retry_at, created_at);
        CREATE TABLE IF NOT EXISTS media_drafts (
          draft_id TEXT PRIMARY KEY NOT NULL,
          local_uri TEXT NOT NULL,
          file_name TEXT NOT NULL,
          mime_type TEXT,
          size_bytes INTEGER,
          captured_at TEXT,
          created_at TEXT NOT NULL,
          sync_state TEXT NOT NULL DEFAULT 'LOCAL_ONLY'
            CHECK (sync_state IN ('LOCAL_ONLY','QUEUED','UPLOADING','SYNCED','FAILED')),
          attempt_count INTEGER NOT NULL DEFAULT 0,
          next_retry_at TEXT
        );
        CREATE INDEX IF NOT EXISTS media_drafts_created_idx ON media_drafts(created_at DESC);
        CREATE TABLE IF NOT EXISTS couple_journal_entries_cache (
          space_id TEXT NOT NULL,
          entry_id TEXT NOT NULL,
          author_id TEXT NOT NULL,
          ciphertext TEXT NOT NULL,
          nonce TEXT NOT NULL,
          encryption_version INTEGER NOT NULL,
          key_version INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY(space_id,entry_id)
        );
        CREATE INDEX IF NOT EXISTS couple_journal_entries_cache_time_idx
          ON couple_journal_entries_cache(space_id,created_at DESC);
        CREATE TABLE IF NOT EXISTS cached_entities (
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          server_version INTEGER,
          cached_at TEXT NOT NULL,
          PRIMARY KEY(entity_type, entity_id)
        );
        CREATE TABLE IF NOT EXISTS cached_sync_sections (
          section TEXT PRIMARY KEY NOT NULL,
          payload_json TEXT NOT NULL,
          cursor TEXT NOT NULL,
          generated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_metadata (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS lan_received_bundles (
          transfer_id TEXT PRIMARY KEY NOT NULL,
          scope_type TEXT NOT NULL CHECK (scope_type IN ('EVENT','CIRCLE','ALBUM')),
          scope_id TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 8388608),
          payload_json TEXT NOT NULL,
          received_at TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'STAGED' CHECK (state IN ('STAGED'))
        );
        CREATE INDEX IF NOT EXISTS lan_received_bundles_scope_idx
          ON lan_received_bundles(scope_type,scope_id,state,received_at DESC);
        CREATE TABLE IF NOT EXISTS lan_transfer_sessions (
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
        CREATE INDEX IF NOT EXISTS lan_transfer_sessions_scope_idx
          ON lan_transfer_sessions(scope_type,scope_id,state,updated_at DESC);
        CREATE TABLE IF NOT EXISTS lan_transfer_chunks (
          transfer_id TEXT NOT NULL REFERENCES lan_transfer_sessions(transfer_id) ON DELETE CASCADE,
          chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
          byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 184320),
          sha256 TEXT NOT NULL,
          data_base64url TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY(transfer_id,chunk_index)
        );
        CREATE TABLE IF NOT EXISTS lan_imported_bundles (
          transfer_id TEXT PRIMARY KEY NOT NULL,
          scope_type TEXT NOT NULL CHECK (scope_type IN ('EVENT','CIRCLE','ALBUM')),
          scope_id TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 8388608),
          imported_at TEXT NOT NULL,
          record_count INTEGER NOT NULL CHECK (record_count >= 0),
          section_counts_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS lan_imported_bundles_scope_idx
          ON lan_imported_bundles(scope_type,scope_id,imported_at DESC);
        CREATE TABLE IF NOT EXISTS lan_imported_bundle_records (
          transfer_id TEXT NOT NULL REFERENCES lan_imported_bundles(transfer_id) ON DELETE CASCADE,
          scope_type TEXT NOT NULL CHECK (scope_type IN ('EVENT','CIRCLE','ALBUM')),
          scope_id TEXT NOT NULL,
          section TEXT NOT NULL CHECK (section IN ('spaces','posts','timeline','albums')),
          row_index INTEGER NOT NULL CHECK (row_index >= 0),
          record_id TEXT,
          payload_json TEXT NOT NULL,
          PRIMARY KEY(transfer_id,section,row_index)
        );
        CREATE INDEX IF NOT EXISTS lan_imported_records_scope_idx
          ON lan_imported_bundle_records(scope_type,scope_id,section,transfer_id);
      `);
      const operationColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(sync_operations)');
      const existingOperationColumns = new Set(operationColumns.map(column => column.name));
      const operationAdditions: Array<[string, string]> = [
        ['last_error', 'TEXT'],
        ['server_result_json', 'TEXT'],
      ];
      for (const [name, type] of operationAdditions) {
        if (!existingOperationColumns.has(name)) {
          await db.execAsync(`ALTER TABLE sync_operations ADD COLUMN ${name} ${type}`);
        }
      }
      const draftColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(media_drafts)');
      const existingColumns = new Set(draftColumns.map(column => column.name));
      const additions: Array<[string, string]> = [
        ['upload_id', 'TEXT'],
        ['remote_media_asset_id', 'TEXT'],
        ['last_error', 'TEXT'],
        ['attempt_count', 'INTEGER NOT NULL DEFAULT 0'],
        ['next_retry_at', 'TEXT'],
        ['is_terminal', 'INTEGER NOT NULL DEFAULT 0'],
        ['target_space_id', 'TEXT'],
        ['target_album_id', 'TEXT'],
        ["album_attach_state", "TEXT NOT NULL DEFAULT 'NOT_REQUIRED'"],
        ['album_attach_retry_at', 'TEXT'],
        ['album_attach_attempt_count', 'INTEGER NOT NULL DEFAULT 0'],
        ['requires_user_approval', 'INTEGER NOT NULL DEFAULT 0'],
      ];
      for (const [name, type] of additions) {
        if (!existingColumns.has(name)) await db.execAsync(`ALTER TABLE media_drafts ADD COLUMN ${name} ${type}`);
      }
      await db.execAsync('CREATE INDEX IF NOT EXISTS media_drafts_retry_idx ON media_drafts(sync_state, next_retry_at)');
      await db.execAsync('CREATE INDEX IF NOT EXISTS media_drafts_album_attach_idx ON media_drafts(sync_state, album_attach_state, album_attach_retry_at)');
      return db;
    });
  }
  return databasePromise;
}


export async function clearAccountScopedLocalData(): Promise<void> {
  const db = await getLocalDatabase();
  const drafts = await db.getAllAsync<{ local_uri: string }>('SELECT local_uri FROM media_drafts');
  await db.withTransactionAsync(async () => clearAccountCache(db));
  await deleteOwnedMediaDraftFiles(
    drafts.map(draft => draft.local_uri),
    FileSystem.documentDirectory,
    uri => FileSystem.deleteAsync(uri, { idempotent: true }),
  );
}

