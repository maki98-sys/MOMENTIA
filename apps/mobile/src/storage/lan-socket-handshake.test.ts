import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Buffer } from 'buffer';
import { destroyLanSessionKey, type LanRandomBytes } from './lan-handshake';
import { performLanSocketHandshake } from './lan-socket-handshake';

class FakeSocket extends EventEmitter {
  peer?: FakeSocket;
  destroyed = false;
  write(data: Buffer): boolean {
    if (!this.peer) throw new Error('Socket peer is not connected');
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

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SECRET_A = 'A'.repeat(43);
const SECRET_B = 'B'.repeat(43);
function randomSource(seed: number): LanRandomBytes {
  let counter = seed;
  return async length => {
    const bytes = new Uint8Array(length);
    bytes.fill(counter++);
    return bytes;
  };
}

test('completes mutual QR-secret handshake and derives the same session key', async () => {
  const [a, b] = socketPair();
  const [initiatorKey, responderKey] = await Promise.all([
    performLanSocketHandshake({ socket: a, role: 'initiator', instanceId: A, expectedPeerInstanceId: B, pairingSecret: SECRET_A, randomBytes: randomSource(1) }),
    performLanSocketHandshake({ socket: b, role: 'responder', instanceId: B, expectedPeerInstanceId: A, pairingSecret: SECRET_A, randomBytes: randomSource(2) }),
  ]);
  assert.deepEqual(initiatorKey, responderKey);
  destroyLanSessionKey(initiatorKey);
  destroyLanSessionKey(responderKey);
});

test('rejects a mismatched expected peer identity and closes the socket', async () => {
  const [a, b] = socketPair();
  const initiator = performLanSocketHandshake({ socket: a, role: 'initiator', instanceId: A, expectedPeerInstanceId: '33333333-3333-4333-8333-333333333333', pairingSecret: SECRET_A, randomBytes: randomSource(3) });
  const responder = performLanSocketHandshake({ socket: b, role: 'responder', instanceId: B, expectedPeerInstanceId: A, pairingSecret: SECRET_A, randomBytes: randomSource(4) });
  await assert.rejects(Promise.all([initiator, responder]));
  assert.equal(a.destroyed || b.destroyed, true);
});

test('accepts a short-lived group invitation while returning the authenticated peer identity', async () => {
  const [a, b] = socketPair();
  let authenticatedPeer = '';
  const [initiatorKey, responderKey] = await Promise.all([
    performLanSocketHandshake({
      socket: a, role: 'initiator', instanceId: A, expectedPeerInstanceId: B,
      pairingSecret: SECRET_A, randomBytes: randomSource(8),
    }),
    performLanSocketHandshake({
      socket: b, role: 'responder', instanceId: B, expectedPeerInstanceId: '*',
      pairingSecret: SECRET_A, randomBytes: randomSource(9),
      onPeerIdentity: peerId => { authenticatedPeer = peerId; },
    }),
  ]);
  assert.deepEqual(initiatorKey, responderKey);
  assert.equal(authenticatedPeer, A);
  destroyLanSessionKey(initiatorKey);
  destroyLanSessionKey(responderKey);
});

test('rejects an incorrect pairing secret', async () => {
  const [a, b] = socketPair();
  const results = await Promise.allSettled([
    performLanSocketHandshake({ socket: a, role: 'initiator', instanceId: A, expectedPeerInstanceId: B, pairingSecret: SECRET_A, randomBytes: randomSource(5) }),
    performLanSocketHandshake({ socket: b, role: 'responder', instanceId: B, expectedPeerInstanceId: A, pairingSecret: SECRET_B, randomBytes: randomSource(6) }),
  ]);
  assert.equal(results.every(result => result.status === 'rejected'), true);
  assert.equal(a.destroyed || b.destroyed, true);
});

test('rejects an incomplete handshake after timeout', async () => {
  const socket = new FakeSocket();
  await assert.rejects(
    performLanSocketHandshake({
      socket, role: 'responder', instanceId: B, expectedPeerInstanceId: A,
      pairingSecret: SECRET_A, timeoutMs: 500, randomBytes: randomSource(7),
    }),
    /tiempo límite/,
  );
  assert.equal(socket.destroyed, true);
});
