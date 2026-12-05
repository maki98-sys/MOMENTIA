import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeLanResumeControlMessage,
  encodeLanResumeControlMessage,
  validateLanResumeControlMessage,
} from './lan-resume-control';

const scope = { type: 'EVENT' as const, id: '33333333-3333-4333-8333-333333333333' };
const transferId = '44444444-4444-4444-8444-444444444444';
const digest = 'A'.repeat(43);

test('round-trips an authenticated-channel resume request', () => {
  const request = {
    protocol: 'MOMENTIA-LAN-RESUME' as const,
    version: 1 as const,
    kind: 'resume-request' as const,
    transferId,
    scope,
    byteLength: 184321,
    chunkCount: 2,
    sha256: digest,
  };
  assert.deepEqual(decodeLanResumeControlMessage(encodeLanResumeControlMessage(request)), request);
});

test('accepts a complete and non-overlapping resume bitmap', () => {
  const state = {
    protocol: 'MOMENTIA-LAN-RESUME' as const,
    version: 1 as const,
    kind: 'resume-state' as const,
    transferId,
    scope,
    chunkCount: 4,
    receivedIndexes: [0, 2],
    missingIndexes: [1, 3],
  };
  assert.deepEqual(validateLanResumeControlMessage(state), state);
});

test('rejects overlapping, incomplete, unordered and out-of-range resume indexes', () => {
  const base = {
    protocol: 'MOMENTIA-LAN-RESUME',
    version: 1,
    kind: 'resume-state',
    transferId,
    scope,
    chunkCount: 3,
    receivedIndexes: [0],
    missingIndexes: [1, 2],
  };
  assert.throws(() => validateLanResumeControlMessage({ ...base, missingIndexes: [0, 2] }), /contradictorios/);
  assert.throws(() => validateLanResumeControlMessage({ ...base, missingIndexes: [2] }), /contradictorios/);
  assert.throws(() => validateLanResumeControlMessage({ ...base, receivedIndexes: [1, 0] }), /no es válido/);
  assert.throws(() => validateLanResumeControlMessage({ ...base, missingIndexes: [1, 3] }), /no es válido/);
});

test('rejects scope tampering, invalid hashes and oversized chunks', () => {
  const request = {
    protocol: 'MOMENTIA-LAN-RESUME',
    version: 1,
    kind: 'resume-request',
    transferId,
    scope,
    byteLength: 1,
    chunkCount: 1,
    sha256: digest,
  };
  assert.throws(() => validateLanResumeControlMessage({ ...request, scope: { ...scope, id: '55555555-5555-4555-8555-555555555555' } }) === null);
  assert.throws(() => validateLanResumeControlMessage({ ...request, sha256: 'bad' }), /no es válido/);
  assert.throws(() => validateLanResumeControlMessage({
    protocol: 'MOMENTIA-LAN-RESUME', version: 1, kind: 'resume-chunk', transferId, scope,
    index: 0, data: 'A'.repeat(250_000),
  }), /no es válido/);
});

test('rejects malformed UTF-8 and JSON control frames', () => {
  assert.throws(() => decodeLanResumeControlMessage(new Uint8Array([0xff, 0xfe])), /JSON UTF-8/);
  assert.throws(() => decodeLanResumeControlMessage(new TextEncoder().encode('{')), /JSON UTF-8/);
});
