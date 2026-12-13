import * as FileSystem from 'expo-file-system/legacy';
import * as Network from 'expo-network';
import { fromByteArray, toByteArray } from 'base64-js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { env } from '../config/env';
import { tokenStore } from '../auth/token-store';
import { apiRequest } from '../api/client';
import { getLocalDatabase } from './database';
import { listPendingMediaDrafts, MediaDraft } from './media-drafts';
import { createMediaSyncCoordinator } from './media-sync-coordinator';
import {
  getUploadPartCount,
  getUploadPartRange,
  matchesReceivedUploadPart,
  validateReceivedUploadParts,
  assertUploadAssetNotRejected,
  getMediaUploadSyncDecision,
  MediaUploadRejectedError,
  MediaUploadFailedError,
  MOBILE_UPLOAD_PART_BYTES,
  type ReceivedUploadPart,
} from './media-upload-parts';

type CreateUploadResponse = {
  id?: string;
  upload_id?: string;
  media_asset_id?: string;
  state: string;
};

type UploadResponse = {
  id: string;
  state: string;
  media_asset_id: string;
  asset_status: string;
  moderation_scan_status?: string | null;
  size_bytes: number;
  checksum_sha256: string;
  received_parts?: ReceivedUploadPart[];
};

export type MediaSyncResult = {
  draftId: string;
  state: 'SYNCED' | 'FAILED' | 'SKIPPED';
  message: string;
};

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

function mimeForDraft(draft: MediaDraft): string {
  const mime = draft.mime_type || 'image/jpeg';
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
  if (!allowed.includes(mime)) throw new Error('Formato de imagen no admitido para sincronización.');
  return mime;
}

function retryAt(attemptCount: number): string {
  const baseDelayMs = 30_000;
  const maximumDelayMs = 6 * 60 * 60 * 1000;
  const exponentialDelay = Math.min(maximumDelayMs, baseDelayMs * (2 ** Math.min(attemptCount, 10)));
  const jitteredDelay = Math.round(exponentialDelay * (0.8 + Math.random() * 0.4));
  return new Date(Date.now() + jitteredDelay).toISOString();
}

async function setDraftState(
  draftId: string,
  state: string,
  values: { uploadId?: string; assetId?: string; error?: string; retryAt?: string; terminal?: boolean } = {},
) {
  const db = await getLocalDatabase();
  await db.runAsync(
    `UPDATE media_drafts
     SET sync_state=?, upload_id=COALESCE(?,upload_id),
         remote_media_asset_id=COALESCE(?,remote_media_asset_id), last_error=?,
         attempt_count=CASE WHEN ?='FAILED' THEN attempt_count+1 ELSE attempt_count END,
         next_retry_at=CASE WHEN ? IN ('FAILED','UPLOADING') THEN ? ELSE NULL END,
         is_terminal=?
     WHERE draft_id=?`,
    [state, values.uploadId ?? null, values.assetId ?? null, values.error ?? null,
      state, state, values.retryAt ?? null, values.terminal === true ? 1 : 0, draftId],
  );
}

async function readChunk(localUri: string, position: number, length: number): Promise<Uint8Array> {
  const encoded = await FileSystem.readAsStringAsync(localUri, {
    encoding: FileSystem.EncodingType.Base64,
    position,
    length,
  });
  const bytes = toByteArray(encoded);
  if (bytes.length !== length) {
    bytes.fill(0);
    throw new Error('No se pudo leer un fragmento completo de la fotografía.');
  }
  return bytes;
}

async function checksumFile(localUri: string, sizeBytes: number): Promise<string> {
  const hash = sha256.create();
  for (let position = 0; position < sizeBytes; position += MOBILE_UPLOAD_PART_BYTES) {
    const length = Math.min(MOBILE_UPLOAD_PART_BYTES, sizeBytes - position);
    const bytes = await readChunk(localUri, position, length);
    hash.update(bytes);
    bytes.fill(0);
  }
  return bytesToHex(hash.digest());
}

async function uploadPart(
  uploadId: string,
  partNumber: number,
  bytes: Uint8Array,
  checksumSha256: string,
  token: string,
): Promise<void> {
  const root = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
  if (!root) throw new Error('El almacenamiento temporal no está disponible.');
  const directory = root + 'momentia-upload-parts/';
  const partUri = directory + uploadId + '-' + partNumber + '.bin';
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true }).catch(() => undefined);
  await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => undefined);

  let base64 = fromByteArray(bytes);
  try {
    await FileSystem.writeAsStringAsync(partUri, base64, {
      encoding: FileSystem.EncodingType.Base64,
    });
  } finally {
    base64 = '';
  }

  try {
    const result = await FileSystem.uploadAsync(
      `${env.apiUrl}/media/uploads/${encodeURIComponent(uploadId)}/parts/${partNumber}`,
      partUri,
      {
        httpMethod: 'PUT',
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'X-Part-SHA256': checksumSha256,
          Accept: 'application/json',
        },
      },
    );
    if (result.status < 200 || result.status >= 300) {
      let message = 'El servidor no pudo recibir una parte de la fotografía.';
      try {
        const body = JSON.parse(result.body) as { message?: string };
        message = body.message ?? message;
      } catch { /* Keep the safe fallback message. */ }
      throw new Error(message);
    }
  } finally {
    await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => undefined);
  }
}

async function uploadOne(draft: MediaDraft): Promise<MediaSyncResult> {
  try {
    if (!draft.local_uri) throw new Error('No existe el archivo local.');
    const info = await FileSystem.getInfoAsync(draft.local_uri);
    if (!info.exists || !info.size || info.size > MAX_UPLOAD_BYTES) {
      throw new Error('El archivo no existe o supera el límite de 200 MiB.');
    }
    const sizeBytes = info.size;
    const mimeType = mimeForDraft(draft);

    // Two bounded passes avoid materializing the full media file in memory:
    // pass one calculates the whole-file digest; pass two transfers 4 MiB parts.
    const checksumSha256 = await checksumFile(draft.local_uri, sizeBytes);
    const token = await tokenStore.get();
    if (!token) throw new Error('Inicia sesión para subir tus fotografías.');

    await setDraftState(draft.draft_id, 'UPLOADING');
    const created = await apiRequest<CreateUploadResponse>('/media/uploads', {
      method: 'POST',
      headers: { 'Idempotency-Key': draft.draft_id },
      body: JSON.stringify({
        fileName: draft.file_name,
        mimeType,
        sizeBytes,
        checksumSha256,
        ...(draft.captured_at ? { capturedAt: draft.captured_at } : {}),
        gpsConsent: false,
      }),
    });
    const uploadId = created.upload_id ?? created.id;
    if (!uploadId) throw new Error('El servidor no devolvió el identificador de carga.');
    await setDraftState(draft.draft_id, 'UPLOADING', {
      uploadId,
      ...(created.media_asset_id ? { assetId: created.media_asset_id } : {}),
    });

    const remote = await apiRequest<UploadResponse>(`/media/uploads/${encodeURIComponent(uploadId)}`);
    if (Number(remote.size_bytes) !== sizeBytes || remote.checksum_sha256.toLowerCase() !== checksumSha256) {
      throw new Error('La carga remota no coincide con el archivo local. Se detuvo la transferencia.');
    }
    assertUploadAssetNotRejected(remote.asset_status, remote.moderation_scan_status);
    if (['uploaded', 'processing', 'completed'].includes(remote.state)) {
      const assetId = remote.media_asset_id || created.media_asset_id;
      if (!assetId) throw new Error('El servidor no devolvió el identificador del archivo recibido.');
      if (getMediaUploadSyncDecision(remote.asset_status, remote.moderation_scan_status) !== 'READY') {
        await setDraftState(draft.draft_id, 'UPLOADING', { uploadId, assetId, retryAt: new Date(Date.now() + 30_000).toISOString() });
        return { draftId: draft.draft_id, state: 'SKIPPED', message: 'La fotografía llegó al servidor; sigue en revisión o procesamiento y se comprobará de nuevo automáticamente.' };
      }
      await setDraftState(draft.draft_id, 'SYNCED', { uploadId, assetId });
      return { draftId: draft.draft_id, state: 'SYNCED', message: 'Fotografía procesada y lista para el álbum.' };
    }
    if (!['created', 'uploading'].includes(remote.state)) {
      throw new Error('El servidor no permite continuar esta carga en su estado actual.');
    }

    const receivedParts = remote.received_parts ?? [];
    const partCount = getUploadPartCount(sizeBytes);
    validateReceivedUploadParts(receivedParts, partCount);
    for (let partNumber = 0; partNumber < partCount; partNumber += 1) {
      const { position, length } = getUploadPartRange(sizeBytes, partNumber);
      const bytes = await readChunk(draft.local_uri, position, length);
      try {
        const partChecksum = bytesToHex(sha256(bytes));
        if (matchesReceivedUploadPart(receivedParts, partNumber, length, partChecksum)) continue;
        await uploadPart(uploadId, partNumber, bytes, partChecksum, token);
      } finally {
        bytes.fill(0);
      }
    }

    const completed = await apiRequest<UploadResponse>(
      `/media/uploads/${encodeURIComponent(uploadId)}/complete`,
      { method: 'POST' },
    );
    assertUploadAssetNotRejected(completed.asset_status, completed.moderation_scan_status);
    const assetId = completed.media_asset_id || remote.media_asset_id || created.media_asset_id;
    if (!assetId) throw new Error('El servidor no devolvió el identificador del archivo completado.');
    if (getMediaUploadSyncDecision(completed.asset_status, completed.moderation_scan_status) !== 'READY') {
      await setDraftState(draft.draft_id, 'UPLOADING', { uploadId, assetId, retryAt: new Date(Date.now() + 30_000).toISOString() });
      return { draftId: draft.draft_id, state: 'SKIPPED', message: 'La fotografía fue recibida y está pendiente de revisión o procesamiento; se volverá a comprobar automáticamente.' };
    }
    await setDraftState(draft.draft_id, 'SYNCED', { uploadId, assetId });
    return { draftId: draft.draft_id, state: 'SYNCED', message: 'Fotografía procesada y lista para el álbum.' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error inesperado al sincronizar.';
    const terminalRejection = error instanceof MediaUploadRejectedError || error instanceof MediaUploadFailedError;
    await setDraftState(draft.draft_id, 'FAILED', {
      error: message,
      ...(!terminalRejection ? { retryAt: retryAt(draft.attempt_count ?? 0) } : { terminal: true }),
    });
    return { draftId: draft.draft_id, state: 'FAILED', message };
  }
}

async function attachPendingAlbumDrafts(): Promise<void> {
  const db = await getLocalDatabase();
  const now = new Date().toISOString();
  const pending = await db.getAllAsync<MediaDraft>(
    `SELECT * FROM media_drafts
     WHERE sync_state='SYNCED' AND album_attach_state='PENDING'
       AND target_space_id IS NOT NULL AND target_album_id IS NOT NULL
       AND remote_media_asset_id IS NOT NULL
       AND (album_attach_retry_at IS NULL OR album_attach_retry_at<=?)
     ORDER BY created_at ASC,draft_id ASC LIMIT 50`,
    [now],
  );

  for (const draft of pending) {
    try {
      await apiRequest(
        `/spaces/${encodeURIComponent(draft.target_space_id!)} /albums/${encodeURIComponent(draft.target_album_id!)}/items`.replace(' ', ''),
        { method: 'POST', body: JSON.stringify({ mediaAssetId: draft.remote_media_asset_id }) },
      );
      await db.runAsync(
        `UPDATE media_drafts
         SET album_attach_state='ATTACHED',album_attach_retry_at=NULL,last_error=NULL
         WHERE draft_id=? AND sync_state='SYNCED'`,
        [draft.draft_id],
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No se pudo añadir la fotografía al álbum.';
      const attempt = draft.album_attach_attempt_count ?? 0;
      await db.runAsync(
        `UPDATE media_drafts
         SET album_attach_attempt_count=album_attach_attempt_count+1,
             album_attach_retry_at=?,last_error=?
         WHERE draft_id=? AND sync_state='SYNCED' AND album_attach_state='PENDING'`,
        [retryAt(attempt), message, draft.draft_id],
      );
    }
  }
}

async function runPendingMediaSync(forceRetry = false): Promise<MediaSyncResult[]> {
  const network = await Network.getNetworkStateAsync();
  if (network.isConnected === false || network.isInternetReachable === false) {
    const pending = await listPendingMediaDrafts(50);
    return pending.map(draft => ({
      draftId: draft.draft_id,
      state: 'SKIPPED' as const,
      message: 'Sin conexión a Internet. La fotografía permanece guardada en este dispositivo.',
    }));
  }

  const results: MediaSyncResult[] = [];
  if (forceRetry) {
    // A deliberate tap on Sync is an explicit request to retry now, even if
    // exponential backoff has not elapsed. Snapshot the queue once so a failed
    // draft cannot be selected repeatedly during this same manual attempt.
    const pending = await listPendingMediaDrafts(50, false);
    for (const draft of pending) results.push(await uploadOne(draft));
    await attachPendingAlbumDrafts();
    return results;
  }

  // Automatic/background callers process bounded pages of due drafts only.
  // Failed rows leave the due set after backoff is scheduled, allowing later
  // drafts to make progress without repeatedly retrying the same failure.
  for (let batch = 0; batch < 10; batch += 1) {
    const pending = await listPendingMediaDrafts(50, true);
    if (!pending.length) break;
    for (const draft of pending) results.push(await uploadOne(draft));
    if (pending.length < 50) break;
  }
  await attachPendingAlbumDrafts();
  return results;
}

const coordinateMediaSync = createMediaSyncCoordinator<MediaSyncResult>(
  forceRetry => runPendingMediaSync(forceRetry),
);

export function syncPendingMedia(options: { forceRetry?: boolean } = {}): Promise<MediaSyncResult[]> {
  return coordinateMediaSync(options.forceRetry === true);
}
