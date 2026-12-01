import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeLanStreamFrame,
  LanStreamFrameDecoder,
  LanStreamFrameError,
} from './lan-stream-framing';
import type { LanSecureEnvelope } from './lan-secure-channel';

const first: LanSecureEnvelope = {
  version: 1,
  from: '7f9d8a11-62f4-4d5b-9f41-2c5b4a8f1001',
  to: '7f9d8a11-62f4-4d5b-9f41-2c5b4a8f1002',
  sequence: '0',
  ciphertext: 'AAECAwQFBgc',
};
const second: LanSecureEnvelope = { ...first, sequence: '1', ciphertext: 'AQIDBAUGBwg' };

function join(...chunks: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

test('decodes a frame split across header and payload chunks', () => {
  const encoded = encodeLanStreamFrame(first);
  const decoder = new LanStreamFrameDecoder();
  assert.deepEqual(decoder.push(encoded.slice(0, 2)), []);
  assert.deepEqual(decoder.push(encoded.slice(2, 9)), []);
  assert.deepEqual(decoder.push(encoded.slice(9)), [first]);
  decoder.close();
});

test('decodes multiple frames from one TCP chunk', () => {
  const decoder = new LanStreamFrameDecoder();
  assert.deepEqual(decoder.push(join(encodeLanStreamFrame(first), encodeLanStreamFrame(second))), [first, second]);
  decoder.close();
});

test('retains an incomplete second frame until its remaining bytes arrive', () => {
  const encoded = encodeLanStreamFrame(second);
  const decoder = new LanStreamFrameDecoder();
  assert.deepEqual(decoder.push(join(encodeLanStreamFrame(first), encoded.slice(0, 5))), [first]);
  assert.deepEqual(decoder.push(encoded.slice(5)), [second]);
  decoder.close();
});

test('rejects zero and oversized frame lengths and closes the decoder', () => {
  const decoder = new LanStreamFrameDecoder();
  assert.throws(() => decoder.push(new Uint8Array([0, 0, 0, 0])), (error: unknown) =>
    error instanceof LanStreamFrameError && error.code === 'INVALID_FRAME_LENGTH');
  assert.throws(() => decoder.push(new Uint8Array([0])), (error: unknown) =>
    error instanceof LanStreamFrameError && error.code === 'DECODER_CLOSED');

  const oversized = new LanStreamFrameDecoder();
  assert.throws(() => oversized.push(new Uint8Array([0, 6, 0, 1])), /longitud/);
});

test('rejects malformed JSON and malformed envelope shapes', () => {
  const malformedJson = new Uint8Array([0, 0, 0, 1, 0xff]);
  const jsonDecoder = new LanStreamFrameDecoder();
  assert.throws(() => jsonDecoder.push(malformedJson), (error: unknown) =>
    error instanceof LanStreamFrameError && error.code === 'INVALID_FRAME_JSON');

  const invalid = new TextEncoder().encode(JSON.stringify({ version: 1, from: 'x' }));
  const frame = new Uint8Array(4 + invalid.length);
  new DataView(frame.buffer).setUint32(0, invalid.length, false);
  frame.set(invalid, 4);
  const envelopeDecoder = new LanStreamFrameDecoder();
  assert.throws(() => envelopeDecoder.push(frame), (error: unknown) =>
    error instanceof LanStreamFrameError && error.code === 'INVALID_FRAME_ENVELOPE');
});

test('rejects a single oversized outgoing frame and data after close', () => {
  const oversized = { ...first, ciphertext: 'x'.repeat(400 * 1024) };
  assert.throws(() => encodeLanStreamFrame(oversized), /límite/);
  const decoder = new LanStreamFrameDecoder();
  decoder.close();
  assert.throws(() => decoder.push(encodeLanStreamFrame(first)), /cerrado/);
});
