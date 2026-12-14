import assert from 'node:assert/strict';
import test from 'node:test';
import { x25519 } from '@noble/curves/ed25519.js';
import { createJournalKeyEnvelope, decodeJournalBase64Url, decryptJournalEntry, encodeJournalBase64Url, encryptJournalEntry, openJournalKeyEnvelope } from './crypto';

const random = (() => { let n = 1; return async (length: number) => Uint8Array.from({length}, () => (n++ * 17) & 255); })();

test('wraps a journal content key for a partner device and rejects altered envelopes', async () => {
  const recipientPrivate = new Uint8Array(32).fill(9);
  const publicKey = encodeJournalBase64Url(x25519.getPublicKey(recipientPrivate));
  const journalKey = new Uint8Array(32).fill(42);
  const envelope = await createJournalKeyEnvelope({
    spaceId:'space-1',ownerUserId:'user-a',recipientUserId:'user-b',keyVersion:1,
    recipientPublicKey:publicKey,journalKey,randomBytes:random,
  });
  const opened = openJournalKeyEnvelope({
    spaceId:'space-1',ownerUserId:'user-a',recipientUserId:'user-b',keyVersion:1,
    recipientPrivateKey:recipientPrivate,envelope,
  });
  assert.deepEqual(opened,journalKey);
  assert.notEqual(envelope.encryptedKey, publicKey);
  assert.throws(() => openJournalKeyEnvelope({
    spaceId:'space-2',ownerUserId:'user-a',recipientUserId:'user-b',keyVersion:1,
    recipientPrivateKey:recipientPrivate,envelope,
  }));
});


test('rejects non-canonical device public-key encodings and binds envelopes to owner, recipient and version', async () => {
  assert.throws(() => decodeJournalBase64Url('A'.repeat(42) + 'B'), /Non-canonical/);
  await assert.rejects(createJournalKeyEnvelope({
    spaceId:'space-1',ownerUserId:'user-a',recipientUserId:'user-b',keyVersion:1,
    recipientPublicKey:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB',journalKey:new Uint8Array(32).fill(1),randomBytes:random,
  }));
  const recipientPrivate = new Uint8Array(32).fill(11);
  const envelope = await createJournalKeyEnvelope({
    spaceId:'space-1',ownerUserId:'user-a',recipientUserId:'user-b',keyVersion:2,
    recipientPublicKey:encodeJournalBase64Url(x25519.getPublicKey(recipientPrivate)),
    journalKey:new Uint8Array(32).fill(8),randomBytes:random,
  });
  for (const context of [
    {spaceId:'space-1',ownerUserId:'user-x',recipientUserId:'user-b',keyVersion:2},
    {spaceId:'space-1',ownerUserId:'user-a',recipientUserId:'user-x',keyVersion:2},
    {spaceId:'space-1',ownerUserId:'user-a',recipientUserId:'user-b',keyVersion:3},
  ]) {
    assert.throws(() => openJournalKeyEnvelope({
      ...context,recipientPrivateKey:recipientPrivate,envelope,
    }));
  }
});

test('rejects a journal nonce source that does not return 96-bit nonces', async () => {
  await assert.rejects(encryptJournalEntry({
    spaceId:'space-1',entryId:'entry-1',keyVersion:1,journalKey:new Uint8Array(32).fill(3),
    plaintext:'private',randomBytes:async length => new Uint8Array(length - 1),
  }), /nonce source/);
});

test('encrypts journal entries with context binding and rejects tampering or cross-entry replay', async () => {
  const key = new Uint8Array(32).fill(7);
  const payload = await encryptJournalEntry({
    spaceId:'space-1',entryId:'entry-1',keyVersion:1,journalKey:key,plaintext:'Nuestro recuerdo privado',
    randomBytes:random,
  });
  assert.equal(decryptJournalEntry({
    spaceId:'space-1',entryId:'entry-1',keyVersion:1,journalKey:key,
    ciphertext:payload.ciphertext,nonce:payload.nonce,
  }),'Nuestro recuerdo privado');
  assert.throws(() => decryptJournalEntry({
    spaceId:'space-1',entryId:'entry-2',keyVersion:1,journalKey:key,
    ciphertext:payload.ciphertext,nonce:payload.nonce,
  }));
  assert.throws(() => decryptJournalEntry({
    spaceId:'space-1',entryId:'entry-1',keyVersion:1,journalKey:key,
    ciphertext:payload.ciphertext.slice(0,-2)+'AA',nonce:payload.nonce,
  }));
});
