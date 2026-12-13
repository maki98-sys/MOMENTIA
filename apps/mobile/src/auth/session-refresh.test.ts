import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldClearRefreshSession } from './session-refresh-policy';

test('clears stored refresh credentials only for definitive authentication rejection', () => {
  assert.equal(shouldClearRefreshSession(401), true);
  assert.equal(shouldClearRefreshSession(403), true);
});

test('preserves stored refresh credentials for transient and non-auth refresh failures', () => {
  for (const status of [400, 408, 425, 429, 500, 502, 503, 504]) {
    assert.equal(shouldClearRefreshSession(status), false, String(status));
  }
});
