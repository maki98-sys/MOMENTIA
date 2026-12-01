import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Buffer } from 'buffer';
import type { LanRandomBytes } from './lan-handshake';
import { establishLanAuthenticatedConnection } from './lan-authenticated-connection';

class FakeSocket extends EventEmitter {
  peer?: FakeSocket;
  destroyed = false;
  private pendingData: Uint8Array[] = [];

  override on(event: string, listener: (...args: unknown[]) => void): this {
    super.on(event, listener);
    if (event === 'data' && this.pendingData.length) {
      const pending = this.pendingData.splice(0);
      queueMicrotask(() => pending.forEach(chunk => this.emit('data', chunk)));
    }
    return this;
  }

  write(data: Buffer): boolean {
    if (!this.peer) throw new Error('Socket peer is not connected');
    const copy = new Uint8Array(data);
    queueMicrotask(() => {
      const peer = this.peer;
      if (!peer || peer.destroyed) return;
      if (peer.listenerCount('data') > 0) peer.emit('data', copy);
      else peer.pendingData.push(copy);
    });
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
const SCOPE = { type: 'EVENT' as const, id: '33333333-3333-4333-8333-333333333333' };

test('authenticates, authorizes the event, then exchanges encrypted application frames', async () => {
  const [a, b] = socketPair();
  const received: string[] = [];
  const authorizeA = async (peer: string, scope: typeof SCOPE) => peer === B && scope.id === SCOPE.id;
  const authorizeB = async (peer: string, scope: typeof SCOPE) => peer === A && scope.id === SCOPE.id;

  const [left, right] = await Promise.all([
    establishLanAuthenticatedConnection({
      socket: a as never, role: 'initiator', instanceId: A, expectedPeerInstanceId: B,
      pairingSecret: SECRET, scope: SCOPE, authorize: authorizeA,
      onFrame: frame => received.push(new TextDecoder().decode(frame.payload)),
      timeoutMs: 1500,
      randomBytes: randomSource(1),
    }),
    establishLanAuthenticatedConnection({
      socket: b as never, role: 'responder', instanceId: B, expectedPeerInstanceId: A,
      pairingSecret: SECRET, scope: SCOPE, authorize: authorizeB,
      onFrame: frame => received.push(new TextDecoder().decode(frame.payload)),
      timeoutMs: 1500,
      randomBytes: randomSource(2),
    }),
  ]);

  left.send('sync', new TextEncoder().encode('authorized-sync'));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(received, ['authorized-sync']);
  left.close();
  right.close();
});

test('refuses to attach the encrypted channel when object authorization is denied', async () => {
  const [a, b] = socketPair();
  let framesDelivered = 0;
  const results = await Promise.allSettled([
    establishLanAuthenticatedConnection({
      socket: a as never, role: 'initiator', instanceId: A, expectedPeerInstanceId: B,
      pairingSecret: SECRET, scope: SCOPE, authorize: async () => false,
      onFrame: () => { framesDelivered += 1; }, timeoutMs: 1500, randomBytes: randomSource(3),
    }),
    establishLanAuthenticatedConnection({
      socket: b as never, role: 'responder', instanceId: B, expectedPeerInstanceId: A,
      pairingSecret: SECRET, scope: SCOPE, authorize: async () => false,
      onFrame: () => { framesDelivered += 1; }, timeoutMs: 1500, randomBytes: randomSource(4),
    }),
  ]);
  assert.equal(results.every(result => result.status === 'rejected'), true);
  assert.equal(a.destroyed || b.destroyed, true);
  assert.equal(framesDelivered, 0);
});


test('closes the socket when the local authorization policy never resolves', async () => {
  const [a, b] = socketPair();
  const results = await Promise.allSettled([
    establishLanAuthenticatedConnection({
      socket: a as never, role: 'initiator', instanceId: A, expectedPeerInstanceId: B,
      pairingSecret: SECRET, scope: SCOPE,
      authorize: () => new Promise<boolean>(() => undefined),
      onFrame: () => undefined, timeoutMs: 500, randomBytes: randomSource(71),
    }),
    establishLanAuthenticatedConnection({
      socket: b as never, role: 'responder', instanceId: B, expectedPeerInstanceId: A,
      pairingSecret: SECRET, scope: SCOPE,
      authorize: async () => true,
      onFrame: () => undefined, timeoutMs: 1500, randomBytes: randomSource(72),
    }),
  ]);
  assert.equal(results.every(result => result.status === 'rejected'), true);
  assert.equal(a.destroyed || b.destroyed, true);
});

test('rejects invalid authorization timeout and scope type before handshake', async () => {
  const [a] = socketPair();
  await assert.rejects(
    establishLanAuthenticatedConnection({
      socket: a as never, role: 'initiator', instanceId: A, expectedPeerInstanceId: B,
      pairingSecret: SECRET, scope: SCOPE, authorize: async () => true,
      onFrame: () => undefined, timeoutMs: 10, randomBytes: randomSource(81),
    }),
    /tiempo límite/,
  );
  assert.equal(a.destroyed, true);

  const [b] = socketPair();
  await assert.rejects(
    establishLanAuthenticatedConnection({
      socket: b as never, role: 'initiator', instanceId: A, expectedPeerInstanceId: B,
      pairingSecret: SECRET, scope: { type: 'UNKNOWN' as never, id: SCOPE.id },
      authorize: async () => true, onFrame: () => undefined,
      randomBytes: randomSource(82),
    }),
    /identificador del recurso/,
  );
  assert.equal(b.destroyed, true);
});
