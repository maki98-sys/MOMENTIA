type SqliteExecutor = {
  runAsync(sql: string): Promise<unknown>;
};

/** Delete account-owned offline state without touching app-level database schema. */
export async function clearAccountScopedLocalData(db: SqliteExecutor): Promise<void> {
  // Child rows are removed before their parents; foreign keys are enabled by the
  // database initializer and cascade also protects imported bundle records.
  await db.runAsync('DELETE FROM sync_operations');
  await db.runAsync('DELETE FROM cached_entities');
  await db.runAsync('DELETE FROM cached_sync_sections');
  await db.runAsync('DELETE FROM sync_metadata');
  await db.runAsync('DELETE FROM lan_received_bundles');
  await db.runAsync('DELETE FROM lan_transfer_sessions');
  await db.runAsync('DELETE FROM lan_imported_bundles');
  await db.runAsync('DELETE FROM media_drafts');
}
