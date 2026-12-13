import { sha256 } from '@noble/hashes/sha256';
import { fromByteArray } from 'base64-js';
import type * as SQLite from 'expo-sqlite';
import type { LanAuthorizationScope } from './lan-authenticated-connection';
import {
  validatePortableBundle,
  type LanBundleInboxRecord,
} from './lan-bundle-inbox';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_TRANSFER_BYTES = 8 * 1024 * 1024;
const SECTIONS = ['spaces', 'posts', 'timeline', 'albums'] as const;

type DatabaseProvider = () => Promise<SQLite.SQLiteDatabase>;
type ImportedBundleRow = {
  transfer_id: string;
  scope_type: LanAuthorizationScope['type'];
  scope_id: string;
  sha256: string;
  byte_length: number;
  imported_at: string;
  record_count: number;
  section_counts_json: string;
};

export type ImportedLanBundleRecord = {
  transfer_id: string;
  scope_type: LanAuthorizationScope['type'];
  scope_id: string;
  section: typeof SECTIONS[number];
  row_index: number;
  record_id: string | null;
  payload_json: string;
};

export type LanBundleImportResult = {
  transferId: string;
  state: 'IMPORTED' | 'DUPLICATE';
  scope: LanAuthorizationScope;
  importedAt: string;
  recordCount: number;
  sectionCounts: Record<string, number>;
};

function isScope(value: unknown): value is LanAuthorizationScope {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && ['EVENT', 'CIRCLE', 'ALBUM'].includes(String((value as Record<string, unknown>).type))
    && typeof (value as Record<string, unknown>).id === 'string'
    && UUID.test(String((value as Record<string, unknown>).id)));
}

function hashPayload(payload: string): { bytes: number; sha256: string } {
  const bytes = new TextEncoder().encode(payload);
  try {
    return {
      bytes: bytes.length,
      sha256: fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_'),
    };
  } finally {
    bytes.fill(0);
  }
}

function parseSectionCounts(value: string): Record<string, number> {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('El resumen de importación LAN está dañado.');
  }
  return parsed as Record<string, number>;
}

/**
 * Imports a staged peer bundle into a separate, explicitly LAN-origin cache.
 * It never writes cached_sync_sections or cached_entities, which remain server-authorized.
 * The staged inbox row is removed in the same SQLite transaction that commits the import.
 */
export async function importStagedLanBundle(
  transferId: string,
  scope: LanAuthorizationScope,
  getDatabase: DatabaseProvider,
): Promise<LanBundleImportResult> {
  if (!UUID.test(transferId) || !isScope(scope)) {
    throw new Error('La importación LAN requiere un identificador y alcance válidos.');
  }
  const db = await getDatabase();
  let result: LanBundleImportResult | undefined;

  const createdFiles: string[] = [];
  try {
    await db.withTransactionAsync(async () => {
    const existingImport = await db.getFirstAsync<ImportedBundleRow>(
      `SELECT transfer_id,scope_type,scope_id,sha256,byte_length,imported_at,record_count,section_counts_json
       FROM lan_imported_bundles WHERE transfer_id=?`,
      [transferId],
    );
    const staged = await db.getFirstAsync<LanBundleInboxRecord>(
      `SELECT transfer_id,scope_type,scope_id,sha256,byte_length,payload_json,received_at,state
       FROM lan_received_bundles
       WHERE transfer_id=? AND scope_type=? AND scope_id=? AND state='STAGED'`,
      [transferId, scope.type, scope.id],
    );

    if (existingImport) {
      if (existingImport.scope_type !== scope.type || existingImport.scope_id !== scope.id
        || (staged && (staged.sha256 !== existingImport.sha256 || staged.byte_length !== existingImport.byte_length))) {
        throw new Error('El identificador de transferencia ya fue importado con otro alcance o contenido.');
      }
      if (staged) {
        await db.runAsync(
          `DELETE FROM lan_received_bundles
           WHERE transfer_id=? AND scope_type=? AND scope_id=? AND state='STAGED'`,
          [transferId, scope.type, scope.id],
        );
      }
      result = {
        transferId,
        state: 'DUPLICATE',
        scope,
        importedAt: existingImport.imported_at,
        recordCount: existingImport.record_count,
        sectionCounts: parseSectionCounts(existingImport.section_counts_json),
      };
      return;
    }

    if (!staged) throw new Error('No existe un paquete pendiente para este evento, círculo o álbum.');
    if (staged.scope_type !== scope.type || staged.scope_id !== scope.id
      || !Number.isSafeInteger(staged.byte_length) || staged.byte_length < 1
      || staged.byte_length > MAX_TRANSFER_BYTES) {
      throw new Error('El paquete pendiente no coincide con el alcance o tamaño permitido.');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(staged.payload_json);
    } catch {
      throw new Error('El contenido del paquete pendiente no es JSON válido.');
    }
    const bundle = validatePortableBundle(parsed, scope);
    const digest = hashPayload(staged.payload_json);
    if (digest.bytes !== staged.byte_length || digest.sha256 !== staged.sha256) {
      throw new Error('La integridad del paquete cambió desde que fue recibido.');
    }

    const sectionCounts: Record<string, number> = {};
    let recordCount = 0;
    for (const section of SECTIONS) {
      const rows = bundle.sections[section];
      if (!rows) continue;
      sectionCounts[section] = rows.length;
      recordCount += rows.length;
    }

    const mediaFiles = bundle.mediaFiles ?? [];
    const targetSpaceId = scope.type === 'ALBUM'
      ? String(bundle.sections.albums?.[0]?.space_id ?? '')
      : scope.id;
    if (!UUID.test(targetSpaceId)) throw new Error('El paquete LAN no identifica el espacio propietario de las fotografías.');
    if (mediaFiles.length > 0) {
      const FileSystem = await import('expo-file-system/legacy');
      const root = FileSystem.documentDirectory;
      if (!root) throw new Error('El almacenamiento local no está disponible para guardar fotografías recibidas.');
      const directory = root + 'momentia-media/';
      await FileSystem.makeDirectoryAsync(directory, { intermediates: true }).catch(() => undefined);
      for (let index = 0; index < mediaFiles.length; index += 1) {
        const media = mediaFiles[index];
        const extension = ({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/heic':'heic','image/heif':'heif'} as Record<string,string>)[media.mimeType];
        const destination = directory + 'lan-' + transferId + '-' + index + '.' + extension;
        await FileSystem.writeAsStringAsync(destination, media.dataBase64, { encoding: FileSystem.EncodingType.Base64 });
        createdFiles.push(destination);
        const targetAlbumId = media.targetAlbumId ?? (scope.type === 'ALBUM' ? scope.id : null);
        const createdAt = new Date().toISOString();
        const draftId = 'lan-' + transferId + '-' + index;
        await db.runAsync(
          `INSERT INTO media_drafts(
            draft_id,local_uri,file_name,mime_type,size_bytes,captured_at,created_at,sync_state,
            target_space_id,target_album_id,album_attach_state,requires_user_approval
          ) VALUES(?,?,?,?,?,? ,?,'LOCAL_ONLY',?,?,?,1)`,
          [draftId,destination,media.fileName,media.mimeType,media.sizeBytes,media.capturedAt ?? null,
            createdAt,targetSpaceId,targetAlbumId,targetAlbumId ? 'PENDING' : 'NOT_REQUIRED'],
        );
      }
      sectionCounts.mediaFiles = mediaFiles.length;
      recordCount += mediaFiles.length;
    }

    const importedAt = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO lan_imported_bundles(
        transfer_id,scope_type,scope_id,sha256,byte_length,imported_at,record_count,section_counts_json
      ) VALUES(?,?,?,?,?,?,?,?)`,
      [transferId,scope.type,scope.id,staged.sha256,staged.byte_length,importedAt,recordCount,JSON.stringify(sectionCounts)],
    );

    for (const section of SECTIONS) {
      const rows = bundle.sections[section] ?? [];
      for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        const row = rows[rowIndex];
        const recordId = typeof row.id === 'string' ? row.id : null;
        await db.runAsync(
          `INSERT INTO lan_imported_bundle_records(
            transfer_id,scope_type,scope_id,section,row_index,record_id,payload_json
          ) VALUES(?,?,?,?,?,?,?)`,
          [transferId,scope.type,scope.id,section,rowIndex,recordId,JSON.stringify(row)],
        );
      }
    }

    const deleted = await db.runAsync(
      `DELETE FROM lan_received_bundles
       WHERE transfer_id=? AND scope_type=? AND scope_id=? AND state='STAGED'`,
      [transferId,scope.type,scope.id],
    );
    if (deleted.changes !== 1) throw new Error('El paquete pendiente cambió durante la importación; no se aplicaron cambios.');

    result = {
      transferId,
      state: 'IMPORTED',
      scope,
      importedAt,
      recordCount,
      sectionCounts,
    };
    });
  } catch (error) {
    if (createdFiles.length > 0) {
      const FileSystem = await import('expo-file-system/legacy');
      await Promise.all(createdFiles.map(path => FileSystem.deleteAsync(path, { idempotent: true }).catch(() => undefined)));
    }
    throw error;
  }

  if (!result) throw new Error('La importación LAN no produjo un resultado.');
  return result;
}

export type ImportedLanBundleSummary = {
  transfer_id: string;
  scope_type: LanAuthorizationScope['type'];
  scope_id: string;
  imported_at: string;
  record_count: number;
  section_counts: Record<string, number>;
};

/** Lists only imported bundles for the exact event, circle, or album scope. */
export async function listImportedLanBundles(
  scope: LanAuthorizationScope,
  getDatabase: DatabaseProvider,
): Promise<ImportedLanBundleSummary[]> {
  if (!isScope(scope)) throw new Error('El alcance de consulta LAN no es válido.');
  const db = await getDatabase();
  const rows = await db.getAllAsync<ImportedBundleRow>(
    `SELECT transfer_id,scope_type,scope_id,sha256,byte_length,imported_at,record_count,section_counts_json
     FROM lan_imported_bundles WHERE scope_type=? AND scope_id=? ORDER BY imported_at DESC`,
    [scope.type, scope.id],
  );
  return rows.map(row => ({
    transfer_id: row.transfer_id,
    scope_type: row.scope_type,
    scope_id: row.scope_id,
    imported_at: row.imported_at,
    record_count: row.record_count,
    section_counts: parseSectionCounts(row.section_counts_json),
  }));
}

/** Reads only imported records belonging to the exact transfer and resource scope. */
export async function getImportedLanBundleRecords(
  transferId: string,
  scope: LanAuthorizationScope,
  getDatabase: DatabaseProvider,
): Promise<ImportedLanBundleRecord[]> {
  if (!UUID.test(transferId) || !isScope(scope)) {
    throw new Error('La consulta de importación LAN no es válida.');
  }
  const db = await getDatabase();
  const imported = await db.getFirstAsync<ImportedBundleRow>(
    `SELECT transfer_id,scope_type,scope_id,sha256,byte_length,imported_at,record_count,section_counts_json
     FROM lan_imported_bundles WHERE transfer_id=? AND scope_type=? AND scope_id=?`,
    [transferId,scope.type,scope.id],
  );
  if (!imported) return [];
  return db.getAllAsync<ImportedLanBundleRecord>(
    `SELECT transfer_id,scope_type,scope_id,section,row_index,record_id,payload_json
     FROM lan_imported_bundle_records
     WHERE transfer_id=? AND scope_type=? AND scope_id=?
     ORDER BY section,row_index`,
    [transferId,scope.type,scope.id],
  );
}
