import assert from 'node:assert/strict';
import testCase from 'node:test';
import { encodeLanTransferReceipt, validateLanTransferReceipt } from './lan-transfer-receipt';

const scope = { type: 'EVENT' as const, id: '33333333-3333-4333-8333-333333333333' };
const result = {
  transferId: '44444444-4444-4444-8444-444444444444',
  byteLength: 128,
  sha256: 'A'.repeat(43),
};

testCase('encodes and validates a durable receipt for the exact transfer and scope', () => {
  const payload = encodeLanTransferReceipt(result, scope, 'STORED');
  const receipt = validateLanTransferReceipt(payload, result, scope);
  assert.equal(receipt.state, 'STORED');
  assert.equal(receipt.transferId, result.transferId);
  assert.deepEqual(receipt.scope, scope);
});

testCase('accepts an idempotent duplicate receipt for the same transfer', () => {
  const payload = encodeLanTransferReceipt(result, scope, 'DUPLICATE');
  assert.equal(validateLanTransferReceipt(payload, result, scope).state, 'DUPLICATE');
});

testCase('rejects a receipt for a different resource scope', () => {
  const payload = encodeLanTransferReceipt(result, scope, 'STORED');
  assert.throws(() => validateLanTransferReceipt(payload, {
    ...result,
  }, { type: 'EVENT', id: '55555555-5555-4555-8555-555555555555' }), /no coincide/);
});

testCase('rejects a receipt for different bytes or transfer id', () => {
  const payload = encodeLanTransferReceipt(result, scope, 'STORED');
  assert.throws(() => validateLanTransferReceipt(payload, {
    ...result, byteLength: 129,
  }, scope), /no coincide/);
  assert.throws(() => validateLanTransferReceipt(payload, {
    ...result, transferId: '55555555-5555-4555-8555-555555555555',
  }, scope), /no coincide/);
});

testCase('rejects malformed receipt payloads and invalid receipt states', () => {
  assert.throws(() => validateLanTransferReceipt(new TextEncoder().encode('{'), result, scope), /JSON UTF-8 válido/);
  const invalid = new TextEncoder().encode(JSON.stringify({
    protocol: 'MOMENTIA-LAN-TRANSFER', version: 1, kind: 'receipt',
    transferId: result.transferId, scope, byteLength: result.byteLength,
    sha256: result.sha256, state: 'SENT',
  }));
  assert.throws(() => validateLanTransferReceipt(invalid, result, scope), /no coincide/);
});
