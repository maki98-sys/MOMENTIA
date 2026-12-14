import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildPendingAlbumAttachmentQuery, buildPendingMediaDraftQuery } from './media-draft-recovery.ts';

test('a process-restarted UPLOADING draft stays due and retains its idempotent upload identity', () => {
  const directory = mkdtempSync(join(tmpdir(), 'momentia-media-restart-'));
  const path = join(directory, 'momentia.db');
  const now = '2026-12-12T17:00:00.000Z';
  try {
    let db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE media_drafts (
        draft_id TEXT PRIMARY KEY NOT NULL,
        local_uri TEXT NOT NULL,
        file_name TEXT NOT NULL,
        sync_state TEXT NOT NULL,
        upload_id TEXT,
        remote_media_asset_id TEXT,
        next_retry_at TEXT,
        is_terminal INTEGER NOT NULL DEFAULT 0,
        requires_user_approval INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `);
    db.prepare(`INSERT INTO media_drafts
      (draft_id,local_uri,file_name,sync_state,upload_id,remote_media_asset_id,next_retry_at,created_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(
        'draft-stopped-mid-transfer', 'file:///photo.jpg', 'photo.jpg', 'UPLOADING',
        'upload-existing', 'asset-existing', null, '2026-12-12T16:00:00.000Z',
      );
    db.prepare(`INSERT INTO media_drafts
      (draft_id,local_uri,file_name,sync_state,next_retry_at,created_at)
      VALUES(?,?,?,?,?,?)`).run(
        'draft-backoff', 'file:///later.jpg', 'later.jpg', 'FAILED',
        '2026-12-12T18:00:00.000Z', '2026-12-12T16:01:00.000Z',
      );
    db.prepare(`INSERT INTO media_drafts
      (draft_id,local_uri,file_name,sync_state,next_retry_at,is_terminal,created_at)
      VALUES(?,?,?,?,?,?,?)`).run(
        'draft-rejected', 'file:///rejected.jpg', 'rejected.jpg', 'FAILED',
        null, 1, '2026-12-12T16:02:00.000Z',
      );
    db.prepare(`INSERT INTO media_drafts
      (draft_id,local_uri,file_name,sync_state,requires_user_approval,created_at)
      VALUES(?,?,?,?,?,?)`).run(
        'lan-photo-awaiting-consent', 'file:///lan-photo.jpg', 'lan-photo.jpg', 'LOCAL_ONLY',
        1, '2026-12-12T15:59:00.000Z',
      );
    db.close();

    // Simulate the app being killed and the local database being reopened.
    db = new DatabaseSync(path);
    const due = db.prepare(buildPendingMediaDraftQuery(50, true, now).sql)
      .all(...buildPendingMediaDraftQuery(50, true, now).params);
    assert.equal(due.length, 1);
    assert.equal(due.some(row => row.draft_id === 'draft-rejected'), false);
    assert.equal(due[0].draft_id, 'draft-stopped-mid-transfer');
    assert.equal(due[0].upload_id, 'upload-existing');
    assert.equal(due[0].remote_media_asset_id, 'asset-existing');
    // draft_id remains the stable idempotency key used by POST /media/uploads.
    assert.equal(due[0].draft_id, 'draft-stopped-mid-transfer');

    const manual = buildPendingMediaDraftQuery(50, false, now);
    const allPending = db.prepare(manual.sql).all(...manual.params);
    assert.deepEqual(allPending.map(row => row.draft_id), [
      'draft-stopped-mid-transfer',
      'draft-backoff',
    ]);
    assert.equal(allPending.some(row => row.draft_id === 'draft-rejected'), false);
    assert.equal(allPending.some(row => row.draft_id === 'lan-photo-awaiting-consent'), false);
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


test('a synced album-target draft remains eligible for attachment after a process restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'momentia-album-attach-restart-'));
  const path = join(directory, 'momentia.db');
  const now = '2026-12-13T14:00:00.000Z';
  try {
    let db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE media_drafts (
        draft_id TEXT PRIMARY KEY NOT NULL,
        local_uri TEXT NOT NULL,
        file_name TEXT NOT NULL,
        sync_state TEXT NOT NULL,
        target_space_id TEXT,
        target_album_id TEXT,
        album_attach_state TEXT,
        album_attach_retry_at TEXT,
        remote_media_asset_id TEXT,
        created_at TEXT NOT NULL
      );
    `);
    db.prepare(`INSERT INTO media_drafts
      (draft_id,local_uri,file_name,sync_state,target_space_id,target_album_id,
       album_attach_state,album_attach_retry_at,remote_media_asset_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
        'draft-ready-pending-attach', 'file:///photo.jpg', 'photo.jpg', 'SYNCED',
        'event-1', 'album-1', 'PENDING', null, 'asset-1', '2026-12-13T13:00:00.000Z',
      );
    db.prepare(`INSERT INTO media_drafts
      (draft_id,local_uri,file_name,sync_state,target_space_id,target_album_id,
       album_attach_state,album_attach_retry_at,remote_media_asset_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
        'draft-backoff', 'file:///later.jpg', 'later.jpg', 'SYNCED',
        'event-1', 'album-1', 'PENDING', '2026-12-13T15:00:00.000Z',
        'asset-later', '2026-12-13T13:01:00.000Z',
      );
    db.prepare(`INSERT INTO media_drafts
      (draft_id,local_uri,file_name,sync_state,target_space_id,target_album_id,
       album_attach_state,remote_media_asset_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(
        'draft-no-target', 'file:///other.jpg', 'other.jpg', 'SYNCED',
        null, null, 'NOT_REQUIRED', 'asset-other', '2026-12-13T13:02:00.000Z',
      );
    db.close();

    // Simulate force-close/reopen after upload became SYNCED but before album attach.
    db = new DatabaseSync(path);
    const query = buildPendingAlbumAttachmentQuery(50, now);
    const due = db.prepare(query.sql).all(...query.params);
    assert.equal(due.length, 1);
    assert.equal(due[0].draft_id, 'draft-ready-pending-attach');
    assert.equal(due[0].target_space_id, 'event-1');
    assert.equal(due[0].target_album_id, 'album-1');
    assert.equal(due[0].remote_media_asset_id, 'asset-1');

    const allDue = buildPendingAlbumAttachmentQuery(50, '2026-12-13T16:00:00.000Z');
    const later = db.prepare(allDue.sql).all(...allDue.params);
    assert.deepEqual(later.map(row => row.draft_id), [
      'draft-ready-pending-attach',
      'draft-backoff',
    ]);
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
