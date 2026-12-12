import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { recoverStaleUploadingOperations } from './offline-queue-recovery.ts';

function openDatabase(filename) {
  const sqlite = new DatabaseSync(filename);
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS sync_operations (
      operation_id TEXT PRIMARY KEY NOT NULL,
      state TEXT NOT NULL,
      next_retry_at TEXT,
      last_error TEXT,
      updated_at TEXT NOT NULL
    );
  `);
  return {
    async runAsync(sql, ...params) {
      const result = sqlite.prepare(sql).run(...params);
      return { changes: Number(result.changes) };
    },
    getAll(sql) { return sqlite.prepare(sql).all(); },
    close() { sqlite.close(); },
  };
}

test('file-backed SQLite recovers only stale uploads and preserves idempotency after reopen', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'momentia-offline-queue-sqlite-'));
  const filename = join(directory, 'offline-queue.db');
  let db = openDatabase(filename);
  const now = '2026-12-12T13:30:00.000Z';
  const staleBefore = '2026-12-12T13:25:00.000Z';
  const staleId = '11111111-1111-4111-8111-111111111111';
  const recentId = '22222222-2222-4222-8222-222222222222';
  const queuedId = '33333333-3333-4333-8333-333333333333';

  try {
    const insert = db.getAll.bind(db);
    void insert;
    const sqlite = new DatabaseSync(filename);
    try {
      sqlite.prepare(`INSERT INTO sync_operations(operation_id,state,next_retry_at,last_error,updated_at)
        VALUES(?,?,?,?,?)`).run(staleId, 'UPLOADING', '2026-12-12T14:00:00.000Z', null, '2026-12-12T13:20:00.000Z');
      sqlite.prepare(`INSERT INTO sync_operations(operation_id,state,next_retry_at,last_error,updated_at)
        VALUES(?,?,?,?,?)`).run(recentId, 'UPLOADING', null, null, '2026-12-12T13:29:00.000Z');
      sqlite.prepare(`INSERT INTO sync_operations(operation_id,state,next_retry_at,last_error,updated_at)
        VALUES(?,?,?,?,?)`).run(queuedId, 'QUEUED', null, null, '2026-12-12T13:20:00.000Z');
    } finally {
      sqlite.close();
    }

    const recovered = await recoverStaleUploadingOperations(db, now, staleBefore);
    assert.equal(recovered, 1);
    db.close();

    // Reopen the same persistent file to verify the recovery was committed.
    db = openDatabase(filename);
    const sqlite = new DatabaseSync(filename);
    try {
      const rows = sqlite.prepare('SELECT * FROM sync_operations ORDER BY operation_id').all();
      const stale = rows.find(row => row.operation_id === staleId);
      const recent = rows.find(row => row.operation_id === recentId);
      const queued = rows.find(row => row.operation_id === queuedId);

      assert.equal(stale.state, 'FAILED_RETRYABLE');
      assert.equal(stale.next_retry_at, null);
      assert.equal(stale.updated_at, now);
      assert.match(stale.last_error, /misma clave idempotente/);
      assert.equal(stale.operation_id, staleId);

      assert.equal(recent.state, 'UPLOADING');
      assert.equal(recent.updated_at, '2026-12-12T13:29:00.000Z');
      assert.equal(queued.state, 'QUEUED');
      assert.equal(queued.updated_at, '2026-12-12T13:20:00.000Z');
    } finally {
      sqlite.close();
    }
  } finally {
    try { db.close(); } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
});
