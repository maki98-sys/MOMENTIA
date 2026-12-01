import { apiRequest } from '../api/client';
import { getRegisteredDeviceId } from '../notifications/push-registration';
import { getLocalDatabase } from './database';

export const SYNC_SNAPSHOT_SECTIONS = [
  'profile',
  'relationships',
  'blocks',
  'spaces',
  'posts',
  'comments',
  'reactions',
  'timeline',
  'albums',
  'notifications',
  'notificationPreferences',
  'devices',
  'rsvps',
  'coupleJournal',
  'coupleKeyEnvelopes',
  'media',
] as const;

export type SyncSnapshotSection = typeof SYNC_SNAPSHOT_SECTIONS[number];
type SyncPullResponse = {
  changes: Array<{
    sequence_id: string;
    entity_type: string;
    entity_id: string;
    change_type: string;
    occurred_at: string;
    payload: null;
  }>;
  nextCursor: string;
  hasMore: boolean;
  resetRequired: boolean;
  resetReason: 'cursor_ahead' | 'history_expired' | null;
  refreshRequired: boolean;
  serverCursor: string;
};
type SnapshotResponse = {
  snapshotId: string;
  data: Partial<Record<SyncSnapshotSection, unknown[]>>;
  sections: SyncSnapshotSection[];
  nextOffsets: Partial<Record<SyncSnapshotSection, number>>;
  hasMore: boolean;
  cursor: string;
  generatedAt: string;
};
type LocalSyncState = { cursor: string };
export type SyncPullResult = {
  state: 'CURRENT' | 'UPDATED' | 'RESET';
  cursor: string;
  changeCount: number;
  resetReason?: string;
};

let pullInFlight: Promise<SyncPullResult> | null = null;

async function persistDeviceCheckpoint(cursor: string): Promise<void> {
  try {
    const deviceId = await getRegisteredDeviceId();
    if (!deviceId) return;
    await apiRequest('/sync/checkpoint', {
      method: 'POST',
      body: JSON.stringify({ deviceId, cursor }),
    });
  } catch {
    // Checkpoints are retention hints; a failed hint must not invalidate a safe local cache.
  }
}

async function readCursor(): Promise<string> {
  const db = await getLocalDatabase();
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM sync_metadata WHERE key='change_cursor'",
  );
  return row?.value ?? '0';
}

async function saveSnapshot(
  sections: Record<string, unknown[]>,
  cursor: string,
  generatedAt: string,
): Promise<void> {
  const db = await getLocalDatabase();
  await db.withTransactionAsync(async () => {
    for (const [section, rows] of Object.entries(sections)) {
      await db.runAsync(
        `INSERT INTO cached_sync_sections(section,payload_json,cursor,generated_at)
         VALUES(?,?,?,?)
         ON CONFLICT(section) DO UPDATE SET
           payload_json=excluded.payload_json,cursor=excluded.cursor,generated_at=excluded.generated_at`,
        [section,JSON.stringify(rows),cursor,generatedAt],
      );
    }
    await db.runAsync(
      `INSERT INTO sync_metadata(key,value,updated_at) VALUES('change_cursor',?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
      [cursor,new Date().toISOString()],
    );
  });
}

async function materializeSnapshot(): Promise<{ cursor: string; generatedAt: string }> {
  const data: Record<string, unknown[]> = Object.fromEntries(
    SYNC_SNAPSHOT_SECTIONS.map(section => [section,[]]),
  );
  let snapshotId: string | undefined;
  let offsets: Partial<Record<SyncSnapshotSection,number>> = {};
  let cursor = '0';
  let generatedAt = new Date().toISOString();
  let pages = 0;
  try {
    do {
      pages += 1;
      if (pages > 200) throw new Error('El snapshot excedió el límite de páginas permitido.');
      const response = await apiRequest<SnapshotResponse>('/sync/snapshot',{
        method:'POST',
        body:JSON.stringify({
          sections:SYNC_SNAPSHOT_SECTIONS,
          limit:500,
          ...(snapshotId ? { snapshotId } : {}),
          ...(Object.keys(offsets).length ? { offsets } : {}),
        }),
      });
      snapshotId = response.snapshotId;
      cursor = response.cursor;
      generatedAt = response.generatedAt;
      for (const section of SYNC_SNAPSHOT_SECTIONS) {
        const rows = response.data[section];
        if (Array.isArray(rows)) data[section].push(...rows);
      }
      offsets = response.nextOffsets ?? {};
      if (!response.hasMore) break;
    } while (true);
  } finally {
    if (snapshotId) {
      try {
        await apiRequest<{ released: boolean }>(`/sync/snapshot/${encodeURIComponent(snapshotId)}`,{
          method:'DELETE',
        });
      } catch {
        // Server-side snapshot sessions expire automatically after 30 minutes.
      }
    }
  }
  await saveSnapshot(data,cursor,generatedAt);
  return { cursor,generatedAt };
}

async function runPull(): Promise<SyncPullResult> {
  let cursor = await readCursor();
  let changeCount = 0;
  let shouldReset = false;
  let resetReason: string | undefined;

  for (let page = 0; page < 200; page += 1) {
    const response = await apiRequest<SyncPullResponse>(
      `/sync/pull?cursor=${encodeURIComponent(cursor)}&limit=500`,
    );
    changeCount += response.changes.length;
    if (response.resetRequired) {
      shouldReset = true;
      resetReason = response.resetReason ?? 'server_requested_reset';
      break;
    }
    cursor = response.nextCursor;
    if (!response.hasMore) {
      if (!response.refreshRequired) {
        const db = await getLocalDatabase();
        await db.runAsync(
          `INSERT INTO sync_metadata(key,value,updated_at) VALUES('change_cursor',?,?)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
          [cursor,new Date().toISOString()],
        );
        await persistDeviceCheckpoint(cursor);
        return { state:'CURRENT',cursor,changeCount };
      }
      break;
    }
  }

  // The change log deliberately contains no entity payloads. Refresh authorized
  // sections via snapshot instead of applying stale or permission-revoked rows.
  const snapshot = await materializeSnapshot();
  await persistDeviceCheckpoint(snapshot.cursor);
  return {
    state: shouldReset ? 'RESET' : 'UPDATED',
    cursor:snapshot.cursor,
    changeCount,
    ...(resetReason ? { resetReason } : {}),
  };
}

export function pullServerChanges(): Promise<SyncPullResult> {
  if (pullInFlight) return pullInFlight;
  pullInFlight = runPull().finally(() => {
    pullInFlight = null;
  });
  return pullInFlight;
}

export async function hasCachedSyncSection(section: SyncSnapshotSection): Promise<boolean> {
  const db = await getLocalDatabase();
  const row = await db.getFirstAsync<{ section: string }>(
    'SELECT section FROM cached_sync_sections WHERE section=?', [section],
  );
  return Boolean(row);
}

export async function refreshAuthorizedSnapshot(): Promise<string> {
  const snapshot = await materializeSnapshot();
  await persistDeviceCheckpoint(snapshot.cursor);
  return snapshot.cursor;
}

export async function getCachedSyncSection<T = unknown>(section: SyncSnapshotSection): Promise<T[]> {
  const db = await getLocalDatabase();
  const row = await db.getFirstAsync<{ payload_json: string }>(
    'SELECT payload_json FROM cached_sync_sections WHERE section=?',
    [section],
  );
  if (!row) return [];
  try {
    const value = JSON.parse(row.payload_json) as unknown;
    return Array.isArray(value) ? value as T[] : [];
  } catch {
    return [];
  }
}

export async function getLocalSyncState(): Promise<LocalSyncState> {
  return { cursor: await readCursor() };
}
