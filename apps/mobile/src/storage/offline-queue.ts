import * as Crypto from 'expo-crypto';
import * as Network from 'expo-network';
import { ApiError, apiRequest } from '../api/client';
import { getLocalDatabase } from './database';

export const SYNC_OPERATION_TYPES = [
  'post.create',
  'space.create',
  'timeline.add',
  'comment.create',
  'comment.update',
  'comment.remove',
  'reaction.set',
  'reaction.remove',
  'album.item.add',
  'album.item.remove',
  'event.rsvp.set',
  'event.rsvp.remove',
  'couple.journal.create',
  'couple.journal.update',
  'couple.journal.remove',
  'circle.join_request.create',
  'circle.join_request.cancel',
  'circle.join_request.respond',
  'event.invitation.create',
  'event.invitation.respond',
  'event.invitation.cancel',
] as const;

export type SyncOperationType = typeof SYNC_OPERATION_TYPES[number];
export type SyncOperationState =
  | 'LOCAL_ONLY'
  | 'QUEUED'
  | 'UPLOADING'
  | 'SERVER_PROCESSING'
  | 'SYNCED'
  | 'FAILED_RETRYABLE'
  | 'FAILED_PERMANENT'
  | 'CANCELLED';

export type QueuedSyncOperation = {
  operation_id: string;
  entity_id: string;
  operation_type: SyncOperationType;
  payload_json: string;
  payload_version: number;
  state: SyncOperationState;
  attempt_count: number;
  next_retry_at: string | null;
  dependency_ids_json: string;
  created_at: string;
  updated_at: string;
  last_error: string | null;
  server_result_json: string | null;
};

export type EnqueueSyncOperationInput = {
  entityId: string;
  type: SyncOperationType;
  payload: Record<string, unknown>;
  dependencyIds?: string[];
};

export type SyncQueueResult = {
  operationId: string;
  state: 'SYNCED' | 'SERVER_PROCESSING' | 'FAILED_RETRYABLE' | 'FAILED_PERMANENT' | 'SKIPPED';
  error?: string;
};

type PushResult = {
  operationId: string;
  state: 'succeeded' | 'rejected' | 'processing';
  result?: unknown;
  errorCode?: string;
};

type PushResponse = {
  accepted: number;
  rejected: number;
  results: PushResult[];
};

let syncInFlight: Promise<SyncQueueResult[]> | null = null;
const MAX_ATTEMPTS = 12;
const MAX_BATCH_SIZE = 50;

function retryAt(attempt: number): string {
  const delay = Math.min(6 * 60 * 60 * 1000, 15_000 * (2 ** Math.min(attempt, 10)));
  return new Date(Date.now() + Math.round(delay * (0.8 + Math.random() * 0.4))).toISOString();
}

function isRetryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status === 408 || error.status === 425 || error.status === 429 || error.status >= 500;
}

function safePayload(payload: Record<string, unknown>): string {
  const serialized = JSON.stringify(payload);
  const utf8Bytes = encodeURIComponent(serialized).replace(/%[0-9A-F]{2}/gi, 'U').length;
  if (utf8Bytes > 64_000) {
    throw new Error('La operación supera el límite de 64 KB.');
  }
  return serialized;
}

export async function enqueueSyncOperation(input: EnqueueSyncOperationInput): Promise<string> {
  if (!input.entityId.trim()) throw new Error('entityId es obligatorio.');
  if (!SYNC_OPERATION_TYPES.includes(input.type)) throw new Error('Tipo de operación offline no admitido.');
  const payloadJson = safePayload(input.payload);
  const dependencies = [...new Set(input.dependencyIds ?? [])];
  if (dependencies.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
    throw new Error('Una dependencia tiene un identificador inválido.');
  }
  const operationId = Crypto.randomUUID();
  const now = new Date().toISOString();
  const db = await getLocalDatabase();

  await db.withTransactionAsync(async () => {
    if (dependencies.includes(operationId)) throw new Error('Una operación no puede depender de sí misma.');
    for (const dependencyId of dependencies) {
      const dependency = await db.getFirstAsync<{ state: SyncOperationState }>(
        'SELECT state FROM sync_operations WHERE operation_id=?',
        [dependencyId],
      );
      if (!dependency) throw new Error('No se puede encolar: una dependencia no existe.');
      if (dependency.state === 'FAILED_PERMANENT' || dependency.state === 'CANCELLED') {
        throw new Error('No se puede encolar: una dependencia terminó sin sincronizar.');
      }
    }
    await db.runAsync(
      `INSERT INTO sync_operations(
        operation_id,entity_id,operation_type,payload_json,payload_version,state,
        attempt_count,next_retry_at,dependency_ids_json,created_at,updated_at,last_error,server_result_json
      ) VALUES(?,?,?,?,1,'QUEUED',0,NULL,?,?,?,NULL,NULL)`,
      [operationId,input.entityId,input.type,payloadJson,JSON.stringify(dependencies),now,now],
    );
  });
  return operationId;
}

export async function listSyncOperations(limit = 100): Promise<QueuedSyncOperation[]> {
  const boundedLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const db = await getLocalDatabase();
  return db.getAllAsync<QueuedSyncOperation>(
    'SELECT * FROM sync_operations ORDER BY created_at DESC LIMIT ?',
    [boundedLimit],
  );
}

async function prepareReadyBatch(): Promise<QueuedSyncOperation[]> {
  const db = await getLocalDatabase();
  const now = new Date().toISOString();
  const ready: QueuedSyncOperation[] = [];
  // Page through all due candidates in stable key order. Filtering only the first
  // 50 rows can starve later independent operations when older rows await dependencies.
  let cursorCreatedAt = '';
  let cursorOperationId = '';

  while (ready.length < MAX_BATCH_SIZE) {
    const rows = await db.getAllAsync<QueuedSyncOperation>(
      `SELECT * FROM sync_operations
       WHERE state IN ('QUEUED','FAILED_RETRYABLE','SERVER_PROCESSING')
         AND (next_retry_at IS NULL OR next_retry_at<=?)
         AND (created_at>? OR (created_at=? AND operation_id>?))
       ORDER BY created_at ASC, operation_id ASC LIMIT ?`,
      [now,cursorCreatedAt,cursorCreatedAt,cursorOperationId,MAX_BATCH_SIZE],
    );
    if (!rows.length) break;

    for (const row of rows) {
      cursorCreatedAt = row.created_at;
      cursorOperationId = row.operation_id;
      const dependencies = JSON.parse(row.dependency_ids_json) as string[];
      let waiting = false;
      let failed = false;

      for (const dependencyId of dependencies) {
        const dependency = await db.getFirstAsync<{ state: SyncOperationState }>(
          'SELECT state FROM sync_operations WHERE operation_id=?',
          [dependencyId],
        );
        if (!dependency || dependency.state !== 'SYNCED') {
          if (dependency?.state === 'FAILED_PERMANENT' || dependency?.state === 'CANCELLED') {
            failed = true;
          } else {
            waiting = true;
          }
        }
      }

      if (failed) {
        await db.runAsync(
          `UPDATE sync_operations SET state='FAILED_PERMANENT',
           last_error='Una operación requerida no pudo sincronizarse.',updated_at=?
           WHERE operation_id=?`,
          [now,row.operation_id],
        );
        continue;
      }

      if (!waiting) ready.push(row);
      if (ready.length >= MAX_BATCH_SIZE) break;
    }

    if (rows.length < MAX_BATCH_SIZE) break;
  }

  return ready;
}

async function runSync(): Promise<SyncQueueResult[]> {
  const network = await Network.getNetworkStateAsync();
  if (network.isConnected === false || network.isInternetReachable === false) {
    return [{ operationId: '', state: 'SKIPPED', error: 'Sin conexión; las operaciones siguen guardadas localmente.' }];
  }

  const db = await getLocalDatabase();
  const now = new Date().toISOString();
  // Recover only genuinely stale claims; another app process may still be uploading.
  const staleBefore = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  await db.runAsync(
    `UPDATE sync_operations SET state='FAILED_RETRYABLE',next_retry_at=NULL,
     last_error='Sincronización interrumpida; se reintentará con la misma clave idempotente.',updated_at=?
     WHERE state='UPLOADING' AND updated_at<=?`,
    [now,staleBefore],
  );

  const batch = await prepareReadyBatch();
  if (!batch.length) return [];
  const claimed: QueuedSyncOperation[] = [];
  await db.withTransactionAsync(async () => {
    for (const operation of claimed) {
      const claim = await db.runAsync(
        `UPDATE sync_operations SET state='UPLOADING',attempt_count=attempt_count+1,
         updated_at=? WHERE operation_id=? AND state IN ('QUEUED','FAILED_RETRYABLE','SERVER_PROCESSING')`,
        [now,operation.operation_id],
      );
      // A different process may have claimed this row after our candidate scan.
      if (claim.changes === 1) claimed.push(operation);
    }
  });
  if (!claimed.length) return [];

  const operations = claimed.map(operation => ({
    operationId: operation.operation_id,
    type: operation.operation_type,
    payload: JSON.parse(operation.payload_json) as Record<string, unknown>,
  }));

  try {
    const response = await apiRequest<PushResponse>('/sync/push', {
      method: 'POST',
      body: JSON.stringify({ operations }),
    });
    const byId = new Map(response.results.map(result => [result.operationId,result]));
    const results: SyncQueueResult[] = [];
    for (const operation of claimed) {
      const result = byId.get(operation.operation_id);
      const attempt = operation.attempt_count + 1;
      const timestamp = new Date().toISOString();
      if (!result) {
        const message = 'El servidor no devolvió resultado para esta operación.';
        await db.runAsync(
          `UPDATE sync_operations SET state='FAILED_RETRYABLE',next_retry_at=?,last_error=?,updated_at=?
           WHERE operation_id=?`,
          [retryAt(attempt),message,timestamp,operation.operation_id],
        );
        results.push({ operationId: operation.operation_id,state:'FAILED_RETRYABLE',error:message });
      } else if (result.state === 'succeeded') {
        await db.runAsync(
          `UPDATE sync_operations SET state='SYNCED',next_retry_at=NULL,last_error=NULL,
           server_result_json=?,updated_at=? WHERE operation_id=?`,
          [JSON.stringify(result.result ?? null),timestamp,operation.operation_id],
        );
        results.push({ operationId: operation.operation_id,state:'SYNCED' });
      } else if (result.state === 'processing') {
        await db.runAsync(
          `UPDATE sync_operations SET state='SERVER_PROCESSING',next_retry_at=?,last_error=NULL,updated_at=?
           WHERE operation_id=?`,
          [retryAt(attempt),timestamp,operation.operation_id],
        );
        results.push({ operationId: operation.operation_id,state:'SERVER_PROCESSING' });
      } else {
        const message = result.errorCode ?? 'SYNC_OPERATION_REJECTED';
        const permanent = true;
        await db.runAsync(
          `UPDATE sync_operations SET state=?,next_retry_at=NULL,last_error=?,updated_at=?
           WHERE operation_id=?`,
          [permanent ? 'FAILED_PERMANENT' : 'FAILED_RETRYABLE',message,timestamp,operation.operation_id],
        );
        results.push({ operationId: operation.operation_id,state:'FAILED_PERMANENT',error:message });
      }
    }
    return results;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error inesperado al sincronizar.';
    const retryable = isRetryable(error);
    const timestamp = new Date().toISOString();
    const results: SyncQueueResult[] = [];
    for (const operation of claimed) {
      const attempt = operation.attempt_count + 1;
      const permanent = !retryable || attempt >= MAX_ATTEMPTS;
      await db.runAsync(
        `UPDATE sync_operations SET state=?,next_retry_at=?,last_error=?,updated_at=?
         WHERE operation_id=?`,
        [permanent ? 'FAILED_PERMANENT' : 'FAILED_RETRYABLE',
          permanent ? null : retryAt(attempt),message,timestamp,operation.operation_id],
      );
      results.push({
        operationId: operation.operation_id,
        state: permanent ? 'FAILED_PERMANENT' : 'FAILED_RETRYABLE',
        error: message,
      });
    }
    return results;
  }
}

export function syncPendingOperations(): Promise<SyncQueueResult[]> {
  if (syncInFlight) return syncInFlight;
  syncInFlight = runSync().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

export async function retrySyncOperation(operationId: string): Promise<void> {
  const db = await getLocalDatabase();
  const result = await db.runAsync(
    `UPDATE sync_operations SET state='QUEUED',attempt_count=0,next_retry_at=NULL,
     last_error=NULL,updated_at=?
     WHERE operation_id=? AND state='FAILED_RETRYABLE'`,
    [new Date().toISOString(),operationId],
  );
  if (result.changes !== 1) throw new Error('Solo se pueden reintentar fallos transitorios. Si el servidor rechazó la operación, corrige los datos y crea una operación nueva.');
}

export async function cancelSyncOperation(operationId: string): Promise<void> {
  const db = await getLocalDatabase();
  const result = await db.runAsync(
    `UPDATE sync_operations SET state='CANCELLED',next_retry_at=NULL,updated_at=?
     WHERE operation_id=? AND state IN ('LOCAL_ONLY','QUEUED','FAILED_RETRYABLE','FAILED_PERMANENT')`,
    [new Date().toISOString(),operationId],
  );
  if (result.changes !== 1) throw new Error('La operación ya comenzó a sincronizarse o no existe.');
}
