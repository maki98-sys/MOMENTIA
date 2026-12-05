import assert from 'node:assert/strict';
import test from 'node:test';
import { fromByteArray, toByteArray } from 'base64-js';
import {
  attachLanSecureChannelToSocket,
} from './lan-tcp-transport';
import type { LanSecureChannel, LanSecureEnvelope, LanSecureFrame } from './lan-secure-channel';

class FakeSocket {
  listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  writes: Uint8Array[] = [];
  destroyed = false;
  writeReturns = true;
  on(event: string, listener: (...args: unknown[]) => void) {
    const current = this.listeners.get(event) ?? [];
    current.push(listener);
    this.listeners.set(event, current);
    return this;
  }
  write(data: Uint8Array) {
    this.writes.push(new Uint8Array(data));
    return this.writeReturns;
  }
  destroy() {
    this.destroyed = true;
    for (const listener of this.listeners.get('close') ?? []) listener();
  }
  emit(event: string, value?: unknown) {
    for (const listener of this.listeners.get(event) ?? []) listener(value);
  }
}

function secureChannel(): LanSecureChannel {
  let closed = false;
  return {
    encrypt(type, payload) {
      if (closed) throw new Error('closed');
      return {
        version: 1,
        from: '7f9d8a11-62f4-4d5b-9f41-2c5b4a8f1001',
        to: '7f9d8a11-62f4-4d5b-9f41-2c5b4a8f1002',
        sequence: '0',
        ciphertext: fromByteArray(Uint8Array.from([type === 'sync' ? 1 : 0, ...payload])).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_'),
      };
    },
    decrypt(envelope: LanSecureEnvelope): LanSecureFrame {
      if (closed || envelope.version !== 1) throw new Error('invalid');
      return {
        type: 'sync',
        payload: toByteArray(envelope.ciphertext.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (envelope.ciphertext.length % 4)) % 4)).slice(1),
        from: envelope.from,
        to: envelope.to,
        sequence: BigInt(envelope.sequence),
      };
    },
    close() { closed = true; },
  };
}

test('sends encrypted channel envelopes through the TCP framing codec', () => {
  const socket = new FakeSocket();
  const channel = secureChannel();
  const connection = attachLanSecureChannelToSocket(socket, channel, () => {});
  connection.send('sync', new Uint8Array([1, 2, 3]));
  assert.equal(socket.writes.length, 1);
  assert.ok(socket.writes[0].length > 4);
  connection.close();
  assert.equal(socket.destroyed, true);
});

test('delivers decrypted frames and closes on malformed input', () => {
  const socket = new FakeSocket();
  const received: LanSecureFrame[] = [];
  const connection = attachLanSecureChannelToSocket(socket, secureChannel(), frame => received.push(frame));
  const payload = new TextEncoder().encode(JSON.stringify({
    version: 1,
    from: '7f9d8a11-62f4-4d5b-9f41-2c5b4a8f1001',
    to: '7f9d8a11-62f4-4d5b-9f41-2c5b4a8f1002',
    sequence: '0',
    ciphertext: fromByteArray(Uint8Array.from([1, 8, 9])).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_'),
  }));
  const frame = new Uint8Array(4 + payload.length);
  new DataView(frame.buffer).setUint32(0, payload.length, false);
  frame.set(payload, 4);
  socket.emit('data', frame);
  assert.equal(received.length, 1);
  assert.deepEqual(Array.from(received[0].payload), [8, 9]);

  socket.emit('data', new Uint8Array([0, 0, 0, 0]));
  assert.equal(socket.destroyed, true);
  connection.close();
});

test('socket close releases decoder and secure channel exactly once', () => {
  const socket = new FakeSocket();
  let closes = 0;
  const connection = attachLanSecureChannelToSocket(socket, secureChannel(), () => {}, () => { closes += 1; });
  socket.emit('close');
  connection.close();
  assert.equal(closes, 1);
  assert.equal(socket.destroyed, false);
});


test('queues subsequent frames while TCP backpressure is active and flushes on drain', () => {
  const socket = new FakeSocket();
  const connection = attachLanSecureChannelToSocket(socket, secureChannel(), () => {});
  socket.writeReturns = false;
  connection.send('sync', new Uint8Array([1]));
  assert.equal(socket.writes.length, 1);
  connection.send('sync', new Uint8Array([2]));
  connection.send('sync', new Uint8Array([3]));
  assert.equal(socket.writes.length, 1, 'must not write more data while the socket is blocked');
  socket.writeReturns = true;
  socket.emit('drain');
  assert.equal(socket.writes.length, 3, 'queued frames flush in order after drain');
  connection.close();
});
