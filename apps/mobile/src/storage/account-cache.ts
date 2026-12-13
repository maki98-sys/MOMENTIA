type SqliteExecutor = {
  runAsync(sql: string): Promise<unknown>;
};

/** Delete account-owned offline state without touching app-level database schema. */
export async function clearAccountScopedLocalData(db: SqliteExecutor): Promise<void> {
  // Child rows are removed before their parents; foreign keys are enabled by the
  // database initializer and cascade also protects imported bundle records.
  await db.runAsync('DELETE FROM sync_operations');
  await db.runAsync('DELETE FROM couple_journal_entries_cache');
  await db.runAsync('DELETE FROM cached_entities');
  await db.runAsync('DELETE FROM cached_sync_sections');
  await db.runAsync('DELETE FROM sync_metadata');
  await db.runAsync('DELETE FROM lan_received_bundles');
  await db.runAsync('DELETE FROM lan_transfer_sessions');
  await db.runAsync('DELETE FROM lan_imported_bundles');
  await db.runAsync('DELETE FROM media_drafts');
}

/** Remove only files created in this app's private media-draft directory. */
export async function deleteOwnedMediaDraftFiles(
  localUris: string[],
  documentDirectory: string | null,
  deleteFile: (uri: string) => Promise<unknown>,
): Promise<void> {
  if (!documentDirectory) return;
  const root = documentDirectory.endsWith('/') ? documentDirectory : documentDirectory + '/';
  const ownedPrefix = root + 'momentia-media/';
  await Promise.all(localUris
    .filter(uri => {
      if (!uri.startsWith(ownedPrefix)) return false;
      const filename = uri.slice(ownedPrefix.length);
      return /^[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(filename);
    })
    .map(uri => deleteFile(uri).catch(() => undefined)));
}
