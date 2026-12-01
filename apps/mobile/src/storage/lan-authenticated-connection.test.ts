import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Buffer } from 'buffer';
import type { LanRandomBytes } from './lan-handshake';
import { establishLanAuthenticatedConnection } from './lan-authenticated-connection';
import type { LanSecureFrame } from './lan-secure-channel';
import type { SocketLike } from './lan-tcp-transport';

class FakeSocket extends EventEmitter implements SocketLike {
  peer?: FakeSocket;
  destroyed = false;

  write(data: Buffer): boolean {
    if (!this.peer || this.destroyed) throw new Error('Socket is not connected.');
    const copy = new Uint8Array(data);
    queueMicrotask(() => this.peer?.emit('data', copy));
    return true;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
    if (this.peer && !this.peer.destroyed) {
      this.peer.destroyed = true;
      this.peer.emit('close');
    }
  }
}

function socketPair(): [FakeSocket, FakeSocket] {
  const left = new FakeSocket();
  const right = new FakeSocket();
  left.peer = right;
  right.peer = left;
  return [left, right];
}

function randomSource(seed: number): LanRandomBytes {
  let counter = seed;
  return async length => {
    const bytes = new Uint8Array(length);
    bytes.fill(counter++);
    return bytes;
  };
}

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SECRET = 'A'.repeat(43);

test('only opens encrypted TCP application frames after mutual QR auth and authorization', async () => {
  const [a, b] = socketPair();
  const receivedAtA: LanSecureFrame[] = [];
  const receivedAtB: LanSecureFrame[] = [];
  let consumedA = 0;
  let consumedB = 0;

  const [connectionA, connectionB] = await Promise.all([
    establishLanAuthenticatedConnection({
      socket: a, role: 'initiator', instanceId: A, expectedPeerInstanceId: B,
      pairingSecret: SECRET, randomBytes: randomSource(11),
      authorizePeer: async peer => peer === B,
      onFrame: frame => receivedAtA.push(frame),
      onPairingSecretConsumed: () => { consumedA += 1; },
    }),
    establishLanAuthenticatedConnection({
      socket: b, role: 'responder', instanceId: B, expectedPeerInstanceId: A,
      pairingSecret: SECRET, randomBytes: randomSource(22),
      authorizePeer: async peer => peer === A,
      onFrame: frame => receivedAtB.push(frame),
      onPairingSecretConsumed: () => { consumedB += 1; },
    }),
  ]);

  connectionA.send('sync', new Uint8Array([4, 5, 6]));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(receivedAtB.length, 1);
  assert.equal(receivedAtB[0].from, A);
  assert.deepEqual(Array.from(receivedAtB[0].payload), [4, 5, 6]);
  assert.equal(receivedAtA.length, 0);
  assert.equal(consumedA, 1);
  assert.equal(consumedB, 1);

  connectionA.close();
  connectionB.close();
});

test('rejects a paired peer when object-scoped authorization denies access', async () => {
  const [a, b] = socketPair();
  const received: LanSecureFrame[] = [];
  const results = await Promise.allSettled([
    establishLanAuthenticatedConnection({
      socket: a, role: 'initiator', instanceId: A, expectedPeerInstanceId: B,
      pairingSecret: SECRET, randomBytes: randomSource(31),
      authorizePeer: () => false, onFrame: frame => received.push(frame),
    }),
    establishLanAuthenticatedConnection({
      socket: b, role: 'responder', instanceId: B, expectedPeerInstanceId: A,
      pairingSecret: SECRET, randomBytes: randomSource(41),
      authorizePeer: () => true, onFrame: frame => received.push(frame),
    }),
  ]);

  assert.equal(results.some(result => result.status === 'rejected'), true);
  assert.equal(a.destroyed || b.destroyed, true);
  assert.equal(received.length, 0);
});

test('does not invoke application frame handler when QR authentication fails', async () => {
  const [a, b] = socketPair();
  const received: LanSecureFrame[] = [];
  const results = await Promise.allSettled([
    establishLanAuthenticatedConnection({
      socket: a, role: 'initiator', instanceId: A, expectedPeerInstanceId: B,
      pairingSecret: SECRET, randomBytes: randomSource(51),
      authorizePeer: () => true, onFrame: frame => received.push(frame),
    }),
    establishLanAuthenticatedConnection({
      socket: b, role: 'responder', instanceId: B, expectedPeerInstanceId: A,
      pairingSecret: 'B'.repeat(43), randomBytes: randomSource(61),
      authorizePeer: () => true, onFrame: frame => received.push(frame),
    }),
  ]);

  assert.equal(results.every(result => result.status === 'rejected'), true);
  assert.equal(received.length, 0);
});
