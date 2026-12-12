import assert from 'node:assert/strict';
import test from 'node:test';
import { persistMediaDraftFile } from './media-draft-file';

test('removes copied media when local database persistence fails', async () => {
  const calls: string[] = [];
  const failure = new Error('sqlite write failed');

  await assert.rejects(
    persistMediaDraftFile(
      async () => { calls.push('copy'); },
      async () => { calls.push('persist'); throw failure; },
      async () => { calls.push('remove'); },
    ),
    error => error === failure,
  );

  assert.deepEqual(calls, ['copy', 'persist', 'remove']);
});

test('removes a partial destination when the file copy fails', async () => {
  const calls: string[] = [];
  const failure = new Error('copy interrupted');

  await assert.rejects(
    persistMediaDraftFile(
      async () => { calls.push('copy'); throw failure; },
      async () => { calls.push('persist'); return 'saved'; },
      async () => { calls.push('remove'); },
    ),
    error => error === failure,
  );

  assert.deepEqual(calls, ['copy', 'remove']);
});

test('keeps the copied media file after the database record is committed', async () => {
  const calls: string[] = [];
  const result = await persistMediaDraftFile(
    async () => { calls.push('copy'); },
    async () => { calls.push('persist'); return 'draft-1'; },
    async () => { calls.push('remove'); },
  );

  assert.equal(result, 'draft-1');
  assert.deepEqual(calls, ['copy', 'persist']);
});
