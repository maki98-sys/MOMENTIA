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
