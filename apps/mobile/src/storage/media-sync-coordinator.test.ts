import assert from 'node:assert/strict';
import test from 'node:test';
import { createMediaSyncCoordinator } from './media-sync-coordinator';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test('queues a manual retry requested while automatic sync is already running', async () => {
  const first = deferred<string[]>();
  const calls: boolean[] = [];
  const coordinate = createMediaSyncCoordinator<boolean>(async force => {
    calls.push(force);
    if (calls.length === 1) return first.promise;
    return ['manual-retry'];
  });

  const automatic = coordinate(false);
  const manual = coordinate(true);
  assert.equal(manual, automatic);
  assert.deepEqual(calls, [false]);

  first.resolve(['automatic']);
  assert.deepEqual(await manual, ['automatic', 'manual-retry']);
  assert.deepEqual(calls, [false, true]);
});

test('coalesces repeated manual requests into one queued forced pass', async () => {
  const first = deferred<string[]>();
  const calls: boolean[] = [];
  const coordinate = createMediaSyncCoordinator<string>(async force => {
    calls.push(force);
    if (calls.length === 1) return first.promise;
    return ['forced'];
  });

  const running = coordinate(false);
  coordinate(true);
  coordinate(true);
  first.resolve(['automatic']);

  assert.deepEqual(await running, ['automatic', 'forced']);
  assert.deepEqual(calls, [false, true]);
});

test('does not queue an extra pass when a manual retry starts the run', async () => {
  const calls: boolean[] = [];
  const coordinate = createMediaSyncCoordinator<string>(async force => {
    calls.push(force);
    return ['done'];
  });

  assert.deepEqual(await coordinate(true), ['done']);
  assert.deepEqual(calls, [true]);
});
