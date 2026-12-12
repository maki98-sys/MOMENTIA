import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { persistMediaDraftFile } from './media-draft-file.ts';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'momentia-media-draft-'));
  const databasePath = join(directory, 'momentia.db');
  const filePath = join(directory, 'photo.jpg');
  const db = new DatabaseSync(databasePath);
  db.exec(`
    CREATE TABLE media_drafts (
      draft_id TEXT PRIMARY KEY NOT NULL,
      local_uri TEXT NOT NULL,
      file_name TEXT NOT NULL,
      sync_state TEXT NOT NULL
    );
  `);
  return {
    directory,
    filePath,
    db,
    cleanup() {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test('removes the copied file when a real SQLite insert fails', async () => {
  const f = fixture();
  try {
    await assert.rejects(
      persistMediaDraftFile(
        async () => writeFileSync(f.filePath, Buffer.from('photo-bytes')),
        async () => {
          // Deliberately violate the table's NOT NULL constraint.
          f.db.prepare('INSERT INTO media_drafts(draft_id,local_uri,file_name,sync_state) VALUES(?,?,?,?)')
            .run('draft-1', null, 'photo.jpg', 'LOCAL_ONLY');
        },
        async () => { if (existsSync(f.filePath)) unlinkSync(f.filePath); },
      ),
    );
    assert.equal(existsSync(f.filePath), false);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM media_drafts').get().count, 0);
  } finally {
    f.cleanup();
  }
});

test('removes a partial file when the copy operation fails after creating it', async () => {
  const f = fixture();
  try {
    await assert.rejects(
      persistMediaDraftFile(
        async () => {
          writeFileSync(f.filePath, Buffer.from('partial'));
          throw new Error('copy interrupted');
        },
        async () => { throw new Error('must not persist'); },
        async () => { if (existsSync(f.filePath)) unlinkSync(f.filePath); },
      ),
      /copy interrupted/,
    );
    assert.equal(existsSync(f.filePath), false);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM media_drafts').get().count, 0);
  } finally {
    f.cleanup();
  }
});

test('keeps the file and durable SQLite row when persistence succeeds', async () => {
  const f = fixture();
  try {
    const result = await persistMediaDraftFile(
      async () => writeFileSync(f.filePath, Buffer.from('complete-photo')),
      async () => f.db.prepare(
        'INSERT INTO media_drafts(draft_id,local_uri,file_name,sync_state) VALUES(?,?,?,?)',
      ).run('draft-2', f.filePath, 'photo.jpg', 'LOCAL_ONLY'),
      async () => { if (existsSync(f.filePath)) unlinkSync(f.filePath); },
    );
    assert.equal(existsSync(f.filePath), true);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS count FROM media_drafts').get().count, 1);
    assert.equal(f.db.prepare('SELECT local_uri FROM media_drafts WHERE draft_id=?').get('draft-2').local_uri, f.filePath);
    assert.equal(Number(result.changes), 1);
  } finally {
    f.cleanup();
  }
});
