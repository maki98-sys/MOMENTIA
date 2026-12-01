import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LanSecureFrame } from './lan-secure-channel';
import type { LanTcpSecureConnection } from './lan-tcp-transport';
import { createLanTransferReceiver, sendLanScopedBundle } from './lan-transfer';

const SCOPE = { type: 'EVENT' as const, id: '33333333-3333-4333-8333-333333333333' };
const TRANSFER_ID = '44444444-4444-4444-8444-444444444444';

function frame(payload: Uint8Array): LanSecureFrame {
  return { type: 'sync', payload, from: '11111111-1111-4111-8111-111111111111',
    to: '22222222-2222-4222-8222-222222222222', sequence: 0n };
}

function mockConnection() {
  const sent: Array<{ type: string; payload: Uint8Array }> = [];
  const connection = {
    send(type: 'control' | 'sync' | 'media', payload: Uint8Array) {
      sent.push({ type, payload: new Uint8Array(payload) });
    },
    close() {},
  } as LanTcpSecureConnection;
  return { connection, sent };
}

test('sends a scoped bundle and receiver reconstructs only after hash verification', async () => {
  const { connection, sent } = mockConnection();
  const source = { eventId: SCOPE.id, attendees: ['a', 'b'], note: 'LAN sync' };
  const sentResult = await sendLanScopedBundle(connection, SCOPE, source, async () => TRANSFER_ID);
  let received: unknown;
  const receiver = createLanTransferReceiver({
    scope: SCOPE,
    onComplete(value, result) {
      received = value;
      assert.deepEqual(result, sentResult);
    },
  });
  for (const item of sent) await receiver.receive(frame(item.payload));
  assert.deepEqual(received, source);
  assert.equal(sent.every(item => item.type === 'sync'), true);
});

test('rejects a manifest for a different event scope', async () => {
  const { connection, sent } = mockConnection();
  await sendLanScopedBundle(connection, SCOPE, { private: 'data' }, async () => TRANSFER_ID);
  let completed = false;
  const receiver = createLanTransferReceiver({
    scope: { type: 'EVENT', id: '55555555-5555-4555-8555-555555555555' },
    onComplete: () => { completed = true; },
  });
  await assert.rejects(receiver.receive(frame(sent[0].payload)), /no corresponde al recurso autorizado/);
  assert.equal(completed, false);
});

test('rejects a duplicate fragment and closes the receiver', async () => {
  const { connection, sent } = mockConnection();
  await sendLanScopedBundle(connection, SCOPE, { payload: 'x'.repeat(200 * 1024) }, async () => TRANSFER_ID);
  const receiver = createLanTransferReceiver({ scope: SCOPE, onComplete: () => undefined });
  await receiver.receive(frame(sent[0].payload));
  await receiver.receive(frame(sent[1].payload));
  await assert.rejects(receiver.receive(frame(sent[1].payload)), /fragmento duplicado/);
  await assert.rejects(receiver.receive(frame(sent[1].payload)), /cerrado/);
});

test('rejects modified transfer bytes when SHA-256 no longer matches', async () => {
  const { connection, sent } = mockConnection();
  await sendLanScopedBundle(connection, SCOPE, { payload: 'integrity-check' }, async () => TRANSFER_ID);
  const manifest = JSON.parse(new TextDecoder().decode(sent[0].payload));
  const chunk = JSON.parse(new TextDecoder().decode(sent[1].payload));
  chunk.data = chunk.data.replace(/^./, chunk.data[0] === 'A' ? 'B' : 'A');
  const receiver = createLanTransferReceiver({ scope: SCOPE, onComplete: () => undefined });
  await receiver.receive(frame(sent[0].payload));
  await assert.rejects(
    receiver.receive(frame(new TextEncoder().encode(JSON.stringify(chunk)))),
    /integridad SHA-256/,
  );
  assert.equal(manifest.transferId, TRANSFER_ID);
});

test('rejects bundles larger than the transfer limit and invalid scope identifiers', async () => {
  const { connection } = mockConnection();
  await assert.rejects(
    sendLanScopedBundle(connection, SCOPE, 'x'.repeat(8 * 1024 * 1024)),
    /entre 1 byte y 8 MB/,
  );
  await assert.rejects(
    sendLanScopedBundle(connection, { type: 'EVENT', id: 'not-a-uuid' }, {}),
    /alcance/,
  );
});


test('keeps encoded sync frames below the secure channel payload ceiling', async () => {
  const { connection, sent } = mockConnection();
  await sendLanScopedBundle(connection, SCOPE, { body: 'z'.repeat(200 * 1024) }, async () => TRANSFER_ID);
  assert.equal(sent.length, 3);
  assert.equal(sent.every(item => item.payload.length <= 256 * 1024), true);
});
