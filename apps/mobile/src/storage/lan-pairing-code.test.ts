import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeLanPairingCode, encodeLanPairingCode } from './lan-pairing-code';

const scope={type:'EVENT' as const,id:'123e4567-e89b-42d3-a456-426614174000'};
const code={protocol:'MOMENTIA-LAN-PAIR' as const,version:1 as const,instanceId:'123e4567-e89b-42d3-a456-426614174001',secret:'a'.repeat(43),scope,port:43123};

test('round-trips a one-use pairing QR bound to an exact resource scope',()=>{
  assert.deepEqual(decodeLanPairingCode(encodeLanPairingCode(code),scope),code);
});

test('rejects a pairing code for another event or a malformed secret',()=>{
  assert.throws(()=>decodeLanPairingCode(encodeLanPairingCode(code),{...scope,id:'123e4567-e89b-42d3-a456-426614174002'}));
  assert.throws(()=>encodeLanPairingCode({...code,secret:'bad'}));
});

test('rejects expired group QR invitations', () => {
  const expired = JSON.stringify({ ...code, expiresAt: Date.now() - 1 });
  assert.throws(() => decodeLanPairingCode(expired, scope), /QR/);
});

test('accepts a bounded future expiry on group QR invitations', () => {
  const withExpiry = { ...code, expiresAt: Date.now() + 120000 };
  assert.deepEqual(decodeLanPairingCode(encodeLanPairingCode(withExpiry), scope), withExpiry);
});
