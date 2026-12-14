import type { LanAuthorizationScope } from './lan-authenticated-connection';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

export type LanPairingCode = {
  protocol: 'MOMENTIA-LAN-PAIR';
  version: 1;
  instanceId: string;
  secret: string;
  scope: LanAuthorizationScope;
  port: number;
  expiresAt?: number;
};

export function encodeLanPairingCode(input: LanPairingCode): string {
  if (input.protocol !== 'MOMENTIA-LAN-PAIR' || input.version !== 1
    || !UUID.test(input.instanceId) || !SECRET.test(input.secret)
    || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535
    || (input.expiresAt !== undefined && (!Number.isSafeInteger(input.expiresAt) || input.expiresAt <= Date.now() || input.expiresAt > Date.now() + 5 * 60_000))
    || !['EVENT','CIRCLE','ALBUM'].includes(input.scope.type) || !UUID.test(input.scope.id)) {
    throw new Error('El código QR de emparejamiento LAN contiene datos inválidos.');
  }
  return JSON.stringify(input);
}

export function decodeLanPairingCode(value: string, expectedScope: LanAuthorizationScope): LanPairingCode {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('El código QR LAN es demasiado grande o no es texto.');
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error('El código QR LAN no contiene JSON válido.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('El código QR LAN no tiene el formato esperado.');
  const code = parsed as Record<string, unknown>;
  const scope = code.scope as Record<string, unknown> | null;
  if (code.protocol !== 'MOMENTIA-LAN-PAIR' || code.version !== 1
    || typeof code.instanceId !== 'string' || !UUID.test(code.instanceId)
    || typeof code.secret !== 'string' || !SECRET.test(code.secret)
    || !Number.isInteger(code.port) || Number(code.port) < 1 || Number(code.port) > 65535
    || (code.expiresAt !== undefined && (!Number.isSafeInteger(code.expiresAt) || Number(code.expiresAt) <= Date.now() || Number(code.expiresAt) > Date.now() + 5 * 60_000))
    || !scope || typeof scope !== 'object' || scope.type !== expectedScope.type || scope.id !== expectedScope.id
    || !UUID.test(String(scope.id))
    || Object.keys(code).some(key => !['protocol','version','instanceId','secret','scope','port','expiresAt'].includes(key))) {
    throw new Error('El QR no corresponde a este evento, círculo o álbum autorizado.');
  }
  return code as unknown as LanPairingCode;
}
