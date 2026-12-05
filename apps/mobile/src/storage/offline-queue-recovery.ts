export type OfflineQueueRecoveryDatabase = {
  runAsync(
    sql: string,
    ...params: Array<string | number | null>
  ): Promise<{ changes: number }>;
};

/**
 * Releases only uploads whose claim is older than the recovery threshold.
 * The operation_id is preserved so the server receives the same idempotency key.
 */
export async function recoverStaleUploadingOperations(
  db: OfflineQueueRecoveryDatabase,
  now: string,
  staleBefore: string,
): Promise<number> {
  const result = await db.runAsync(
    `UPDATE sync_operations SET state='FAILED_RETRYABLE',next_retry_at=NULL,
     last_error='Sincronización interrumpida; se reintentará con la misma clave idempotente.',updated_at=?
     WHERE state='UPLOADING' AND updated_at<=?`,
    now,
    staleBefore,
  );
  return result.changes;
}
