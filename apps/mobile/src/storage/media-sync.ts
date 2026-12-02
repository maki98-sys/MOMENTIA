import * as FileSystem from 'expo-file-system/legacy';
import * as Network from 'expo-network';
import { toByteArray } from 'base64-js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { env } from '../config/env';
import { tokenStore } from '../auth/token-store';
import { apiRequest } from '../api/client';
import { getLocalDatabase } from './database';
import { listMediaDrafts, MediaDraft } from './media-drafts';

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
};

export type MediaSyncResult = {
  draftId: string;
  state: 'SYNCED' | 'FAILED' | 'SKIPPED';
  message: string;
};

let syncInFlight: Promise<MediaSyncResult[]> | null = null;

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
  values: { uploadId?: string; assetId?: string; error?: string; retryAt?: string } = {},
) {
  const db = await getLocalDatabase();
  await db.runAsync(
    `UPDATE media_drafts
     SET sync_state=?, upload_id=COALESCE(?,upload_id),
         remote_media_asset_id=COALESCE(?,remote_media_asset_id), last_error=?,
         attempt_count=CASE WHEN ?='FAILED' THEN attempt_count+1 ELSE attempt_count END,
         next_retry_at=CASE WHEN ?='FAILED' THEN ? ELSE NULL END
     WHERE draft_id=?`,
    [state, values.uploadId ?? null, values.assetId ?? null, values.error ?? null,
      state, state, values.retryAt ?? null, draftId],
  );
}

async function uploadOne(draft: MediaDraft): Promise<MediaSyncResult> {
  try {
    if (!draft.local_uri) throw new Error('No existe el archivo local.');
    const info = await FileSystem.getInfoAsync(draft.local_uri);
    if (!info.exists || !info.size || info.size > 50 * 1024 * 1024) {
      throw new Error('El archivo no existe o supera el límite de 50 MB.');
    }
    const mimeType = mimeForDraft(draft);
    const base64 = await FileSystem.readAsStringAsync(draft.local_uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    const bytes = toByteArray(base64);
    if (bytes.length !== info.size) throw new Error('No se pudo leer el archivo completo.');
    const checksumSha256 = bytesToHex(sha256(bytes));

    const token = await tokenStore.get();
    if (!token) throw new Error('Inicia sesión para subir tus fotografías.');

    await setDraftState(draft.draft_id, 'UPLOADING');
    const created = await apiRequest<CreateUploadResponse>('/media/uploads', {
      method: 'POST',
      headers: { 'Idempotency-Key': draft.draft_id },
      body: JSON.stringify({
        fileName: draft.file_name,
        mimeType,
        sizeBytes: bytes.length,
        checksumSha256,
        ...(draft.captured_at ? { capturedAt: draft.captured_at } : {}),
        gpsConsent: false,
      }),
    });
    const uploadId = created.upload_id ?? created.id;
    if (!uploadId) throw new Error('El servidor no devolvió el identificador de carga.');
    await setDraftState(draft.draft_id, 'UPLOADING', { uploadId });

    const result = await FileSystem.uploadAsync(
      `${env.apiUrl}/media/uploads/${uploadId}/content`,
      draft.local_uri,
      {
        httpMethod: 'PUT',
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          Accept: 'application/json',
        },
      },
    );
    if (result.status < 200 || result.status >= 300) {
      let message = 'El servidor no pudo recibir la fotografía.';
      try {
        const body = JSON.parse(result.body) as { message?: string };
        message = body.message ?? message;
      } catch { /* Keep the safe fallback message. */ }
      throw new Error(message);
    }
    const response = JSON.parse(result.body) as UploadResponse;
    await setDraftState(draft.draft_id, 'SYNCED', { uploadId, assetId: response.media_asset_id });
    return {
      draftId: draft.draft_id,
      state: 'SYNCED',
      message: 'Bytes enviados; fotografía en cuarentena para revisión del servidor.',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error inesperado al sincronizar.';
    await setDraftState(draft.draft_id, 'FAILED', {
      error: message,
      retryAt: retryAt(draft.attempt_count ?? 0),
    });
    return { draftId: draft.draft_id, state: 'FAILED', message };
  }
}

async function runPendingMediaSync(): Promise<MediaSyncResult[]> {
  const drafts = await listMediaDrafts();
  const network = await Network.getNetworkStateAsync();
  if (network.isConnected === false || network.isInternetReachable === false) {
    return drafts
      .filter(draft => draft.sync_state !== 'SYNCED')
      .map(draft => ({
        draftId: draft.draft_id,
        state: 'SKIPPED' as const,
        message: 'Sin conexión a Internet. La fotografía permanece guardada en este dispositivo.',
      }));
  }

  const now = Date.now();
  const pending: MediaDraft[] = [];
  const deferred: MediaSyncResult[] = [];
  for (const draft of drafts) {
    if (draft.sync_state === 'SYNCED') continue;
    if (draft.next_retry_at) {
      const retryTime = Date.parse(draft.next_retry_at);
      if (Number.isFinite(retryTime) && retryTime > now) {
        deferred.push({
          draftId: draft.draft_id,
          state: 'SKIPPED',
          message: `Reintento programado para ${new Date(retryTime).toLocaleString()}.`,
        });
        continue;
      }
    }
    pending.push(draft);
  }
  const results: MediaSyncResult[] = [...deferred];
  for (const draft of pending) results.push(await uploadOne(draft));
  return results;
}

export function syncPendingMedia(): Promise<MediaSyncResult[]> {
  if (syncInFlight) return syncInFlight;
  syncInFlight = runPendingMediaSync().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}
