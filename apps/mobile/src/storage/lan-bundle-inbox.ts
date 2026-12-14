import { sha256 } from '@noble/hashes/sha256';
import { fromByteArray, toByteArray } from 'base64-js';
import type * as SQLite from 'expo-sqlite';
import {
  createLanTransferReceiver,
  type LanTransferReceiver,
  type LanTransferResult,
} from './lan-transfer';
import type { LanAuthorizationScope } from './lan-authenticated-connection';
import { beginLanResumableTransfer, markLanResumableTransferStaged, persistLanResumableChunk } from './lan-transfer-resume';

const MAX_TRANSFER_BYTES = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[A-Za-z0-9_-]{43}$/;
const SECTIONS = ['spaces', 'posts', 'timeline', 'albums'] as const;

type PortableSection = typeof SECTIONS[number];
type PortableBundle = {
  protocol: 'MOMENTIA-LAN-BUNDLE';
  version: 1;
  scope: LanAuthorizationScope;
  exportedAt?: string;
  sections: Partial<Record<PortableSection, Array<Record<string, unknown>>>>;
  mediaFiles?: Array<{
    fileName: string; mimeType: string; sizeBytes: number; sha256: string;
    dataBase64: string; capturedAt?: string; targetAlbumId?: string | null;
  }>;
};

export type LanBundleInboxRecord = {
  transfer_id: string;
  scope_type: LanAuthorizationScope['type'];
  scope_id: string;
  sha256: string;
  byte_length: number;
  payload_json: string;
  received_at: string;
  state: 'STAGED';
};

export type LanBundlePersistResult = {
  transferId: string;
  state: 'STORED' | 'DUPLICATE';
  scope: LanAuthorizationScope;
  byteLength: number;
  sha256: string;
};

type DatabaseProvider = () => Promise<SQLite.SQLiteDatabase>;

async function defaultDatabaseProvider(): Promise<SQLite.SQLiteDatabase> {
  const { getLocalDatabase } = await import('./database');
  return getLocalDatabase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isScope(value: unknown): value is LanAuthorizationScope {
  return isRecord(value)
    && ['EVENT', 'CIRCLE', 'ALBUM'].includes(String(value.type))
    && typeof value.id === 'string'
    && UUID.test(value.id);
}

function validateRows(
  section: PortableSection,
  rows: unknown,
  scope: LanAuthorizationScope,
): rows is Array<Record<string, unknown>> {
  if (!Array.isArray(rows) || rows.length > 25_000 || !rows.every(isRecord)) return false;
  if (section === 'spaces') {
    return scope.type !== 'ALBUM'
      && rows.length === 1
      && rows[0].id === scope.id
      && rows[0].type === scope.type
      && rows[0].status === 'active';
  }
  if (section === 'albums') {
    if (scope.type === 'ALBUM') {
      return rows.length >= 1 && rows.every(row => row.album_id === scope.id && typeof row.space_id === 'string' && UUID.test(row.space_id));
    }
    return rows.every(row => row.space_id === scope.id);
  }
  if (scope.type === 'ALBUM') return rows.length === 0;
  return rows.every(row => row.space_id === scope.id);
}

function validateMediaFiles(value: unknown, scope: LanAuthorizationScope, sections: Record<string, unknown>): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 1) return false;
  const albumRows = Array.isArray(sections.albums) ? sections.albums as Array<Record<string, unknown>> : [];
  for (const item of value) {
    if (!isRecord(item)
      || Object.keys(item).some(key => !['fileName','mimeType','sizeBytes','sha256','dataBase64','capturedAt','targetAlbumId'].includes(key))
      || typeof item.fileName !== 'string' || !/^[A-Za-z0-9 _().-]{1,180}$/.test(item.fileName)
      || typeof item.mimeType !== 'string' || !['image/jpeg','image/png','image/webp','image/heic','image/heif'].includes(item.mimeType)
      || !Number.isSafeInteger(item.sizeBytes) || Number(item.sizeBytes) < 1 || Number(item.sizeBytes) > 5 * 1024 * 1024
      || typeof item.sha256 !== 'string' || !HASH.test(item.sha256)
      || typeof item.dataBase64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.dataBase64)
      || (item.capturedAt !== undefined && (typeof item.capturedAt !== 'string' || !Number.isFinite(Date.parse(item.capturedAt))))
      || (item.targetAlbumId !== undefined && item.targetAlbumId !== null && (typeof item.targetAlbumId !== 'string' || !UUID.test(item.targetAlbumId)))) return false;
    const albumId = item.targetAlbumId === undefined ? null : item.targetAlbumId;
    if (scope.type === 'ALBUM' && albumId !== null && albumId !== scope.id) return false;
    if (scope.type === 'ALBUM' && albumId === null && scope.id.length === 0) return false;
    if (scope.type !== 'ALBUM' && albumId !== null
      && !albumRows.some(row => row.album_id === albumId && row.space_id === scope.id)) return false;
    let bytes: Uint8Array;
    try {
      bytes = toByteArray(item.dataBase64);
      if (fromByteArray(bytes) !== item.dataBase64 || bytes.length !== item.sizeBytes || digest(bytes) !== item.sha256) {
        bytes.fill(0);
        return false;
      }
      bytes.fill(0);
    } catch { return false; }
  }
  return true;
}

export function validatePortableBundle(value: unknown, expectedScope: LanAuthorizationScope): PortableBundle {
  if (!isRecord(value)
    || value.protocol !== 'MOMENTIA-LAN-BUNDLE'
    || value.version !== 1
    || !isScope(value.scope)
    || value.scope.type !== expectedScope.type
    || value.scope.id !== expectedScope.id
    || (value.exportedAt !== undefined && (typeof value.exportedAt !== 'string' || !Number.isFinite(Date.parse(value.exportedAt))))
    || !isRecord(value.sections)
    || Object.keys(value).some(key => !['protocol', 'version', 'scope', 'exportedAt', 'sections', 'mediaFiles'].includes(key))
    || Object.keys(value.sections).some(key => !(SECTIONS as readonly string[]).includes(key))) {
    throw new Error('El paquete LAN no cumple el formato portable permitido.');
  }

  const sections = value.sections as Record<string, unknown>;
  if (expectedScope.type === 'ALBUM') {
    if (!Object.prototype.hasOwnProperty.call(sections, 'albums')) {
      throw new Error('El paquete LAN no contiene el álbum autorizado.');
    }
  } else if (!Object.prototype.hasOwnProperty.call(sections, 'spaces')
    || !validateRows('spaces', sections.spaces, expectedScope)) {
    throw new Error('El paquete LAN no contiene el espacio autorizado.');
  }

  if (!validateMediaFiles(value.mediaFiles, expectedScope, sections)) throw new Error('El paquete LAN contiene una fotografía inválida o fuera del alcance autorizado.');

  for (const [section, rows] of Object.entries(sections)) {
    if (!validateRows(section as PortableSection, rows, expectedScope)) {
      throw new Error(`La sección ${section} contiene registros fuera del alcance autorizado.`);
    }
  }
  return value as unknown as PortableBundle;
}

function digest(bytes: Uint8Array): string {
  return fromByteArray(sha256(bytes))
    .replace(/=/g, '')
    .replaceAll('+', '-')
    .replaceAll('/', '_');
}

/**
 * Persists a verified LAN bundle in an isolated inbox. It deliberately does not
 * overwrite server-authorized sync snapshots: a peer's export is not a substitute
 * for a fresh server permission check. The transfer UUID is the idempotency key.
 */
export async function persistLanReceivedBundle(
  db: SQLite.SQLiteDatabase,
  scope: LanAuthorizationScope,
  value: unknown,
  transfer: LanTransferResult,
): Promise<LanBundlePersistResult> {
  if (!isScope(scope)
    || !UUID.test(transfer.transferId)
    || !Number.isSafeInteger(transfer.byteLength)
    || transfer.byteLength < 1
    || transfer.byteLength > MAX_TRANSFER_BYTES
    || !HASH.test(transfer.sha256)) {
    throw new Error('Los metadatos de la transferencia LAN no son válidos.');
  }

  const bundle = validatePortableBundle(value, scope);
  const payloadJson = JSON.stringify(bundle);
  const bytes = new TextEncoder().encode(payloadJson);
  try {
    if (bytes.length !== transfer.byteLength || digest(bytes) !== transfer.sha256) {
      throw new Error('El contenido persistido no coincide con el hash o tamaño verificado del transporte.');
    }

    const receivedAt = new Date().toISOString();
    let inserted = false;
    await db.withTransactionAsync(async () => {
      const insertResult = await db.runAsync(
        `INSERT OR IGNORE INTO lan_received_bundles(
          transfer_id,scope_type,scope_id,sha256,byte_length,payload_json,received_at,state
        ) VALUES(?,?,?,?,?,?,?,'STAGED')`,
        [transfer.transferId, scope.type, scope.id, transfer.sha256, transfer.byteLength, payloadJson, receivedAt],
      );
      inserted = insertResult.changes > 0;
    });

    const existing = await db.getFirstAsync<LanBundleInboxRecord>(
      'SELECT transfer_id,scope_type,scope_id,sha256,byte_length,payload_json,received_at,state FROM lan_received_bundles WHERE transfer_id=?',
      [transfer.transferId],
    );
    if (!existing
      || existing.scope_type !== scope.type
      || existing.scope_id !== scope.id
      || existing.sha256 !== transfer.sha256
      || existing.byte_length !== transfer.byteLength
      || existing.payload_json !== payloadJson) {
      throw new Error('El identificador de transferencia LAN ya existe con contenido diferente.');
    }

    return {
      transferId: transfer.transferId,
      state: inserted ? 'STORED' : 'DUPLICATE',
      scope,
      byteLength: transfer.byteLength,
      sha256: transfer.sha256,
    };
  } finally {
    bytes.fill(0);
  }
}

export async function listStagedLanBundles(
  scope?: LanAuthorizationScope,
): Promise<LanBundleInboxRecord[]> {
  const db = await defaultDatabaseProvider();
  if (scope && !isScope(scope)) throw new Error('El alcance LAN solicitado no es válido.');
  if (scope) {
    return db.getAllAsync<LanBundleInboxRecord>(
      `SELECT transfer_id,scope_type,scope_id,sha256,byte_length,payload_json,received_at,state
       FROM lan_received_bundles WHERE state='STAGED' AND scope_type=? AND scope_id=?
       ORDER BY received_at DESC`,
      [scope.type, scope.id],
    );
  }
  return db.getAllAsync<LanBundleInboxRecord>(
    `SELECT transfer_id,scope_type,scope_id,sha256,byte_length,payload_json,received_at,state
     FROM lan_received_bundles WHERE state='STAGED' ORDER BY received_at DESC`,
  );
}

/** Connects transport verification to durable SQLite staging; no data is auto-applied. */
export function createLanTransferInboxReceiver(options: {
  scope: LanAuthorizationScope;
  onStored?(result: LanBundlePersistResult): Promise<void> | void;
  onError?(error: Error): void;
  getDatabase?: DatabaseProvider;
}): LanTransferReceiver {
  return createLanTransferReceiver({
    scope: options.scope,
    onError: options.onError,
    async onManifest(manifest) {
      const db = await (options.getDatabase ?? defaultDatabaseProvider)();
      await beginLanResumableTransfer(db, manifest);
    },
    async onChunk(manifest, chunk) {
      const db = await (options.getDatabase ?? defaultDatabaseProvider)();
      await persistLanResumableChunk(db, manifest.transferId, manifest.scope, chunk.index, chunk.data);
    },
    async onComplete(value, result) {
      const db = await (options.getDatabase ?? defaultDatabaseProvider)();
      const persisted = await persistLanReceivedBundle(db, options.scope, value, result);
      await markLanResumableTransferStaged(db, result.transferId, options.scope);
      await options.onStored?.(persisted);
    },
  });
}

/**
 * Reads one staged package only when the caller supplies its exact authorized scope.
 * The payload remains quarantined and is never merged into the server snapshot cache.
 */
export async function getStagedLanBundle(
  transferId: string,
  scope: LanAuthorizationScope,
  getDatabase: DatabaseProvider = defaultDatabaseProvider,
): Promise<LanBundleInboxRecord | null> {
  if (!UUID.test(transferId) || !isScope(scope)) {
    throw new Error('La consulta de la bandeja LAN no es válida.');
  }
  const db = await getDatabase();
  return db.getFirstAsync<LanBundleInboxRecord>(
    `SELECT transfer_id,scope_type,scope_id,sha256,byte_length,payload_json,received_at,state
     FROM lan_received_bundles
     WHERE transfer_id=? AND scope_type=? AND scope_id=? AND state='STAGED'`,
    [transferId, scope.type, scope.id],
  );
}

/**
 * Discards a staged package using both transfer ID and exact resource scope.
 * It cannot delete a package belonging to another event, circle, or album.
 */
export async function discardStagedLanBundle(
  transferId: string,
  scope: LanAuthorizationScope,
  getDatabase: DatabaseProvider = defaultDatabaseProvider,
): Promise<boolean> {
  if (!UUID.test(transferId) || !isScope(scope)) {
    throw new Error('La eliminación de la bandeja LAN no es válida.');
  }
  const db = await getDatabase();
  let deleted = false;
  await db.withTransactionAsync(async () => {
    const result = await db.runAsync(
      `DELETE FROM lan_received_bundles
       WHERE transfer_id=? AND scope_type=? AND scope_id=? AND state='STAGED'`,
      [transferId, scope.type, scope.id],
    );
    deleted = result.changes === 1;
  });
  return deleted;
}
