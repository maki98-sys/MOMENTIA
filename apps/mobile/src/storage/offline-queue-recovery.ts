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


/**
 * Authentication failures are retryable: an expired/revoked session must not
 * permanently discard a locally queued mutation. The session listener will
 * resume the queue after the user signs in again.
 */
export function isRetryableSyncHttpStatus(status: number): boolean {
  return status === 401 || status === 408 || status === 425 || status === 429 || status >= 500;
}
