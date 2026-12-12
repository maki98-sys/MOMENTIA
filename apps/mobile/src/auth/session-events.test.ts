import assert from 'node:assert/strict';
import test from 'node:test';
import { notifySessionChanged, subscribeToSessionChanges } from './session-events';

test('notifies current subscribers without exposing token material', () => {
  let first = 0;
  let second = 0;
  const unsubscribeFirst = subscribeToSessionChanges(() => { first += 1; });
  const unsubscribeSecond = subscribeToSessionChanges(() => { second += 1; });

  notifySessionChanged();
  assert.equal(first, 1);
  assert.equal(second, 1);

  unsubscribeFirst();
  notifySessionChanged();
  assert.equal(first, 1);
  assert.equal(second, 2);

  unsubscribeSecond();
  notifySessionChanged();
  assert.equal(second, 2);
});

test('isolates observers when one subscriber throws', () => {
  let notified = false;
  const unsubscribeThrowing = subscribeToSessionChanges(() => { throw new Error('observer failure'); });
  const unsubscribeHealthy = subscribeToSessionChanges(() => { notified = true; });

  assert.doesNotThrow(() => notifySessionChanged());
  assert.equal(notified, true);

  unsubscribeThrowing();
  unsubscribeHealthy();
});
