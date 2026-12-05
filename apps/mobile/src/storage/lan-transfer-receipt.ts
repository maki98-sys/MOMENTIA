import type { LanAuthorizationScope } from './lan-authenticated-connection';
import type { LanTransferResult } from './lan-transfer';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[A-Za-z0-9_-]{43}$/;

export type LanTransferReceipt = {
  protocol: 'MOMENTIA-LAN-TRANSFER';
  version: 1;
  kind: 'receipt';
  transferId: string;
  scope: LanAuthorizationScope;
  byteLength: number;
  sha256: string;
  state: 'STORED' | 'DUPLICATE';
};

export function encodeLanTransferReceipt(
  result: LanTransferResult,
  scope: LanAuthorizationScope,
  state: LanTransferReceipt['state'],
): Uint8Array {
  if (!UUID.test(result.transferId) || !UUID.test(scope.id)
    || !['EVENT', 'CIRCLE', 'ALBUM'].includes(scope.type)
    || !Number.isSafeInteger(result.byteLength) || result.byteLength < 1
    || !HASH.test(result.sha256) || !['STORED', 'DUPLICATE'].includes(state)) {
    throw new Error('La confirmación LAN contiene datos inválidos.');
  }
  const receipt: LanTransferReceipt = {
    protocol: 'MOMENTIA-LAN-TRANSFER',
    version: 1,
    kind: 'receipt',
    transferId: result.transferId,
    scope,
    byteLength: result.byteLength,
    sha256: result.sha256,
    state,
  };
  return new TextEncoder().encode(JSON.stringify(receipt));
}

/** Validates a peer receipt against the exact transfer and authorization scope sent. */
export function validateLanTransferReceipt(
  payload: Uint8Array,
  expected: LanTransferResult,
  expectedScope: LanAuthorizationScope,
): LanTransferReceipt {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
  } catch {
    throw new Error('La confirmación LAN no contiene JSON UTF-8 válido.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('La confirmación LAN tiene un formato inválido.');
  }
  const receipt = value as Record<string, unknown>;
  const scope = receipt.scope as Record<string, unknown> | null;
  if (receipt.protocol !== 'MOMENTIA-LAN-TRANSFER' || receipt.version !== 1
    || receipt.kind !== 'receipt' || !scope
    || scope.type !== expectedScope.type || scope.id !== expectedScope.id
    || receipt.transferId !== expected.transferId
    || receipt.byteLength !== expected.byteLength
    || receipt.sha256 !== expected.sha256
    || !['STORED', 'DUPLICATE'].includes(String(receipt.state))) {
    throw new Error('La confirmación LAN no coincide con la transferencia y el recurso esperados.');
  }
  return receipt as unknown as LanTransferReceipt;
}
