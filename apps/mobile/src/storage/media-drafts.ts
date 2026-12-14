import * as FileSystem from 'expo-file-system/legacy';
import type { ImagePickerAsset } from 'expo-image-picker';
import { getLocalDatabase } from './database';
import { persistMediaDraftFile } from './media-draft-file';

import { buildPendingMediaDraftQuery } from './media-draft-recovery';

export type MediaDraft = {
  draft_id: string;
  local_uri: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
  captured_at: string | null;
  created_at: string;
  sync_state: 'LOCAL_ONLY' | 'QUEUED' | 'UPLOADING' | 'SYNCED' | 'FAILED';
  is_terminal: number;
  attempt_count: number;
  next_retry_at: string | null;
  upload_id?: string | null;
  remote_media_asset_id?: string | null;
  last_error?: string | null;
  target_space_id?: string | null;
  target_album_id?: string | null;
  album_attach_state?: 'NOT_REQUIRED' | 'PENDING' | 'ATTACHED';
  album_attach_retry_at?: string | null;
  album_attach_attempt_count?: number;
  requires_user_approval?: number;
};

export type MediaDraftAlbumTarget = { spaceId: string; albumId: string };

export async function saveMediaDraft(asset: ImagePickerAsset, albumTarget?: MediaDraftAlbumTarget): Promise<MediaDraft> {
  const root = FileSystem.documentDirectory;
  if (!root) throw new Error('El almacenamiento local no está disponible.');

  const draftId = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 12);
  const directory = root + 'momentia-media/';
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true }).catch(() => undefined);

  const extension = asset.mimeType?.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'jpg';
  const destination = directory + draftId + '.' + extension;

  return persistMediaDraftFile(
    () => FileSystem.copyAsync({ from: asset.uri, to: destination }),
    async () => {
      const info = await FileSystem.getInfoAsync(destination);
      if (!info.exists) throw new Error('No se pudo conservar el archivo en el dispositivo.');

      const now = new Date().toISOString();
      const draft: MediaDraft = {
        draft_id: draftId,
        local_uri: destination,
        file_name: asset.fileName || ('momentia-' + draftId + '.' + extension),
        mime_type: asset.mimeType ?? null,
        size_bytes: asset.fileSize ?? (info.size ?? null),
        captured_at: asset.exif?.DateTimeOriginal ? String(asset.exif.DateTimeOriginal) : null,
        created_at: now,
        sync_state: 'LOCAL_ONLY',
        is_terminal: 0,
        attempt_count: 0,
        next_retry_at: null,
        target_space_id: albumTarget?.spaceId ?? null,
        target_album_id: albumTarget?.albumId ?? null,
        album_attach_state: albumTarget ? 'PENDING' : 'NOT_REQUIRED',
        album_attach_retry_at: null,
        album_attach_attempt_count: 0,
      };

      const db = await getLocalDatabase();
      await db.runAsync(
        `INSERT INTO media_drafts(
          draft_id,local_uri,file_name,mime_type,size_bytes,captured_at,created_at,sync_state,
          target_space_id,target_album_id,album_attach_state
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        [draft.draft_id,draft.local_uri,draft.file_name,draft.mime_type,draft.size_bytes,draft.captured_at,
          draft.created_at,draft.sync_state,draft.target_space_id ?? null,draft.target_album_id ?? null,draft.album_attach_state ?? 'NOT_REQUIRED'],
      );
      return draft;
    },
    () => FileSystem.deleteAsync(destination, { idempotent: true }),
  );
}

export async function listMediaDrafts(): Promise<MediaDraft[]> {
  const db = await getLocalDatabase();
  return db.getAllAsync<MediaDraft>('SELECT * FROM media_drafts ORDER BY created_at DESC LIMIT 50');
}

export async function listPendingMediaDrafts(limit = 50, dueOnly = false): Promise<MediaDraft[]> {
  const query = buildPendingMediaDraftQuery(limit, dueOnly);
  const db = await getLocalDatabase();
  return db.getAllAsync<MediaDraft>(query.sql, ...query.params);
}

export async function approveMediaDraftSync(draftId: string): Promise<void> {
  const db = await getLocalDatabase();
  await db.runAsync(
    `UPDATE media_drafts SET requires_user_approval=0
     WHERE draft_id=? AND sync_state!='SYNCED'`,
    [draftId],
  );
}
