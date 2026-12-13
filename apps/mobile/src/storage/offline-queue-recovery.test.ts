import assert from 'node:assert/strict';
import test from 'node:test';
import { recoverStaleUploadingOperations } from './offline-queue-recovery';

test('recovers only stale UPLOADING claims and preserves the operation idempotency key', async () => {
  let statement = '';
  let parameters: Array<string | number | null> = [];
  const db = {
    async runAsync(sql: string, ...params: Array<string | number | null>) {
      statement = sql;
      parameters = params;
      return { changes: 2 };
    },
  };

  const recovered = await recoverStaleUploadingOperations(
    db,
    '2026-12-05T05:30:00.000Z',
    '2026-12-05T05:25:00.000Z',
  );

  assert.equal(recovered, 2);
  assert.match(statement, /SET state='FAILED_RETRYABLE'/);
  assert.match(statement, /next_retry_at=NULL/);
  assert.match(statement, /WHERE state='UPLOADING' AND updated_at<=\?/);
  assert.match(statement, /misma clave idempotente/);
  assert.deepEqual(parameters, [
    '2026-12-05T05:30:00.000Z',
    '2026-12-05T05:25:00.000Z',
  ]);
});


test('treats expired-session 401 as retryable without treating authorization or validation failures as transient', async () => {
  const { isRetryableSyncHttpStatus } = await import('./offline-queue-recovery');

  assert.equal(isRetryableSyncHttpStatus(401), true);
  assert.equal(isRetryableSyncHttpStatus(408), true);
  assert.equal(isRetryableSyncHttpStatus(425), true);
  assert.equal(isRetryableSyncHttpStatus(429), true);
  assert.equal(isRetryableSyncHttpStatus(500), true);
  assert.equal(isRetryableSyncHttpStatus(403), false);
  assert.equal(isRetryableSyncHttpStatus(404), false);
  assert.equal(isRetryableSyncHttpStatus(422), false);
});
