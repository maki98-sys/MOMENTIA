import assert from 'node:assert/strict';
import test from 'node:test';
import { x25519 } from '@noble/curves/ed25519.js';
import { createJournalKeyEnvelope, decryptJournalEntry, encryptJournalEntry, openJournalKeyEnvelope } from './crypto';

const random = (() => { let n = 1; return async (length: number) => Uint8Array.from({length}, () => (n++ * 17) & 255); })();

test('wraps a journal content key for a partner device and rejects altered envelopes', async () => {
  const recipientPrivate = new Uint8Array(32).fill(9);
  const recipientPublicKey = Array.from(x25519.getPublicKey(recipientPrivate), b => b.toString(16).padStart(2,'0')).join('');
  // The public-key exchange uses base64url in production.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const bytes = x25519.getPublicKey(recipientPrivate);
  let binary = ''; for (const b of bytes) binary += String.fromCharCode(b);
  const publicKey = btoa(binary).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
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
  void recipientPublicKey; void alphabet;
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
