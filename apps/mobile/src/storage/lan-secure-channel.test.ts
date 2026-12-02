import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createLanSecureChannel,
  type LanSecureEnvelope,
} from './lan-secure-channel';

const initiatorId = '7f9d8a11-62f4-4d5b-9f41-2c5b4a8f1001';
const responderId = '7f9d8a11-62f4-4d5b-9f41-2c5b4a8f1002';
const sessionKey = new Uint8Array(32).map((_, index) => index + 1);

function createPair() {
  return {
    initiator: createLanSecureChannel({
      sessionKey: sessionKey.slice(),
      localRole: 'initiator',
      initiatorId,
      responderId,
    }),
    responder: createLanSecureChannel({
      sessionKey: sessionKey.slice(),
      localRole: 'responder',
      initiatorId,
      responderId,
    }),
  };
}

test('encrypts and decrypts binary frames in both directions', () => {
  const pair = createPair();
  const firstPayload = new Uint8Array([0, 1, 2, 127, 128, 255]);
  const firstEnvelope = pair.initiator.encrypt('sync', firstPayload);
  const received = pair.responder.decrypt(firstEnvelope);
  assert.equal(received.type, 'sync');
  assert.deepEqual(received.payload, firstPayload);
  assert.equal(received.from, initiatorId);
  assert.equal(received.to, responderId);
  assert.equal(received.sequence, 0n);

  const secondPayload = new TextEncoder().encode('respuesta');
  const secondEnvelope = pair.responder.encrypt('control', secondPayload);
  const returned = pair.initiator.decrypt(secondEnvelope);
  assert.equal(returned.type, 'control');
  assert.deepEqual(returned.payload, secondPayload);
  assert.equal(returned.sequence, 0n);
  pair.initiator.close();
  pair.responder.close();
});

test('rejects tampering without consuming the expected sequence', () => {
  const pair = createPair();
  const payload = new TextEncoder().encode('contenido privado');
  const envelope = pair.initiator.encrypt('media', payload);
  const tampered: LanSecureEnvelope = {
    ...envelope,
    ciphertext: (envelope.ciphertext[0] === 'A' ? 'B' : 'A') + envelope.ciphertext.slice(1),
  };
  assert.throws(() => pair.responder.decrypt(tampered));
  assert.deepEqual(pair.responder.decrypt(envelope).payload, payload);
  pair.initiator.close();
  pair.responder.close();
});

test('rejects replayed frames and out-of-order frames', () => {
  const pair = createPair();
  const first = pair.initiator.encrypt('control', new Uint8Array([1]));
  const second = pair.initiator.encrypt('control', new Uint8Array([2]));
  assert.throws(() => pair.responder.decrypt(second), /secuencia/);
  assert.deepEqual(pair.responder.decrypt(first).payload, new Uint8Array([1]));
  assert.deepEqual(pair.responder.decrypt(second).payload, new Uint8Array([2]));
  assert.throws(() => pair.responder.decrypt(second), /secuencia/);
  pair.initiator.close();
  pair.responder.close();
});

test('rejects an envelope addressed to a different peer', () => {
  const pair = createPair();
  const envelope = pair.initiator.encrypt('sync', new Uint8Array([9]));
  assert.throws(() => pair.responder.decrypt({ ...envelope, to: initiatorId }));
  pair.initiator.close();
  pair.responder.close();
});

test('enforces the 256 KB payload limit and closed-channel lifecycle', () => {
  const pair = createPair();
  assert.throws(() => pair.initiator.encrypt('media', new Uint8Array(256 * 1024 + 1)), /256 KB/);
  pair.initiator.close();
  assert.throws(() => pair.initiator.encrypt('control', new Uint8Array([1])), /cerrado/);
  pair.responder.close();
});
