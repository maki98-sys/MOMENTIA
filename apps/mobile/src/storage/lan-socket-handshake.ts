import { Buffer } from 'buffer';
import {
  createLanHandshakeHello,
  createLanHandshakeProof,
  deriveLanSessionKey,
  destroyLanSessionKey,
  verifyLanHandshakeProof,
  type LanHandshakeHello,
  type LanHandshakeRole,
  type LanSessionKey,
  type LanRandomBytes,
} from './lan-handshake';

const MAX_HANDSHAKE_FRAME_BYTES = 4096;
const MAX_HANDSHAKE_BUFFER_BYTES = 8192;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 8000;

type HandshakeSocket = {
  on(event: string, listener: (...args: unknown[]) => void): HandshakeSocket;
  removeListener?(event: string, listener: (...args: unknown[]) => void): HandshakeSocket;
  write(data: Buffer): boolean;
  destroy(): void;
};

type WireHello = { kind: 'hello'; hello: LanHandshakeHello };
type WireProof = { kind: 'proof'; proof: string };
type WireMessage = WireHello | WireProof;

export type LanSocketHandshakeOptions = {
  socket: HandshakeSocket;
  role: LanHandshakeRole;
  instanceId: string;
  expectedPeerInstanceId: string;
  pairingSecret: string;
  timeoutMs?: number;
  randomBytes?: LanRandomBytes;
  onPeerIdentity?: (peerInstanceId: string) => void;
};

/**
 * Runs the complete mutual QR-secret/HMAC handshake over a newly connected TCP
 * socket. No application payload may be sent until this resolves successfully.
 * The returned session key is fresh for this socket and must be zeroized on close.
 */
export async function performLanSocketHandshake(
  options: LanSocketHandshakeOptions,
): Promise<LanSessionKey> {
  const {
    socket, role, instanceId, expectedPeerInstanceId, pairingSecret,
    timeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
    randomBytes,
  } = options;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30_000) {
    throw new Error('El tiempo límite del handshake LAN no es válido.');
  }
  if (expectedPeerInstanceId !== '*' && instanceId === expectedPeerInstanceId) {
    throw new Error('No se puede autenticar el mismo dispositivo.');
  }

  const deadline = Date.now() + timeoutMs;
  let buffer = new Uint8Array(0);
  const messages: WireMessage[] = [];
  const waiters: Array<{ resolve: (message: WireMessage) => void; reject: (error: Error) => void }> = [];
  let terminalError: Error | null = null;

  const fail = (error: Error) => {
    if (terminalError) return;
    terminalError = error;
    while (waiters.length) waiters.shift()!.reject(error);
  };

  const onData = (raw: unknown) => {
    if (terminalError) return;
    try {
      const chunk = raw instanceof Uint8Array
        ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        : new Uint8Array(Buffer.from(String(raw), 'utf8'));
      if (buffer.length + chunk.length > MAX_HANDSHAKE_BUFFER_BYTES) {
        throw new Error('El búfer del handshake LAN excede el límite.');
      }
      const combined = new Uint8Array(buffer.length + chunk.length);
      combined.set(buffer);
      combined.set(chunk, buffer.length);
      buffer = combined;
      let offset = 0;
      while (buffer.length - offset >= 4) {
        const length = new DataView(buffer.buffer, buffer.byteOffset + offset, 4).getUint32(0, false);
        if (length < 2 || length > MAX_HANDSHAKE_FRAME_BYTES) {
          throw new Error('La longitud del mensaje de handshake LAN no es válida.');
        }
        if (buffer.length - offset - 4 < length) break;
        const start = offset + 4;
        const end = start + length;
        const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(start, end)));
        if (!parsed || typeof parsed !== 'object') throw new Error('Mensaje de handshake LAN inválido.');
        const candidate = parsed as Record<string, unknown>;
        let message: WireMessage;
        if (candidate.kind === 'hello' && candidate.hello && typeof candidate.hello === 'object') {
          const hello = candidate.hello as Record<string, unknown>;
          if (hello.protocolVersion !== '1' || typeof hello.instanceId !== 'string' || typeof hello.nonce !== 'string') {
            throw new Error('Hello LAN inválido.');
          }
          message = { kind: 'hello', hello: hello as unknown as LanHandshakeHello };
        } else if (candidate.kind === 'proof' && typeof candidate.proof === 'string') {
          message = { kind: 'proof', proof: candidate.proof };
        } else {
          throw new Error('Tipo de mensaje de handshake LAN desconocido.');
        }
        const waiter = waiters.shift();
        if (waiter) waiter.resolve(message);
        else {
          if (messages.length >= 2) throw new Error('Se recibieron demasiados mensajes durante el handshake LAN.');
          messages.push(message);
        }
        offset = end;
      }
      if (offset) buffer = buffer.slice(offset);
    } catch (error) {
      fail(error instanceof Error ? error : new Error('Falló el protocolo de handshake LAN.'));
      socket.destroy();
    }
  };

  const onError = (error: unknown) => fail(error instanceof Error ? error : new Error('Falló el socket durante el handshake LAN.'));
  const onClose = () => fail(new Error('El dispositivo cerró el socket antes de completar el handshake LAN.'));
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);

  const nextMessage = async (): Promise<WireMessage> => {
    if (terminalError) throw terminalError;
    if (messages.length) return messages.shift()!;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('El handshake LAN agotó el tiempo límite.');
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const waiter = {
        resolve: (message: WireMessage) => { clearTimeout(timer); resolve(message); },
        reject: (error: Error) => { clearTimeout(timer); reject(error); },
      };
      timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error('El handshake LAN agotó el tiempo límite.'));
      }, remaining);
      waiters.push(waiter);
    });
  };

  const send = (message: WireMessage) => {
    const payload = new TextEncoder().encode(JSON.stringify(message));
    if (payload.length > MAX_HANDSHAKE_FRAME_BYTES) throw new Error('El mensaje de handshake LAN es demasiado grande.');
    const frame = new Uint8Array(4 + payload.length);
    new DataView(frame.buffer).setUint32(0, payload.length, false);
    frame.set(payload, 4);
    socket.write(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
  };

  let sessionKey: LanSessionKey | null = null;
  try {
    const localHello = await createLanHandshakeHello(instanceId, randomBytes);
    let initiatorHello: LanHandshakeHello;
    let responderHello: LanHandshakeHello;
    if (role === 'initiator') {
      initiatorHello = localHello;
      send({ kind: 'hello', hello: localHello });
      const peerMessage = await nextMessage();
      if (peerMessage.kind !== 'hello') throw new Error('Se esperaba el hello del dispositivo remoto.');
      responderHello = peerMessage.hello;
    } else {
      const peerMessage = await nextMessage();
      if (peerMessage.kind !== 'hello') throw new Error('Se esperaba el hello del dispositivo iniciador.');
      initiatorHello = peerMessage.hello;
      responderHello = localHello;
      send({ kind: 'hello', hello: localHello });
    }

    const peerInstanceId = role === 'initiator' ? responderHello.instanceId : initiatorHello.instanceId;
    if ((role === 'initiator' && initiatorHello.instanceId !== instanceId)
      || (role === 'responder' && responderHello.instanceId !== instanceId)
      || peerInstanceId === instanceId
      || (expectedPeerInstanceId !== '*' && peerInstanceId !== expectedPeerInstanceId)) {
      throw new Error('La identidad del dispositivo remoto no coincide con el emparejamiento esperado.');
    }
    options.onPeerIdentity?.(peerInstanceId);
    sessionKey = deriveLanSessionKey(pairingSecret, initiatorHello, responderHello);

    if (role === 'initiator') {
      send({
        kind: 'proof',
        proof: createLanHandshakeProof(sessionKey, 'initiator', initiatorHello, responderHello),
      });
      const peerProof = await nextMessage();
      if (peerProof.kind !== 'proof'
        || !verifyLanHandshakeProof(sessionKey, 'responder', initiatorHello, responderHello, peerProof.proof)) {
        throw new Error('No se pudo verificar la prueba de autenticación del dispositivo remoto.');
      }
    } else {
      const peerProof = await nextMessage();
      if (peerProof.kind !== 'proof'
        || !verifyLanHandshakeProof(sessionKey, 'initiator', initiatorHello, responderHello, peerProof.proof)) {
        throw new Error('No se pudo verificar la prueba de autenticación del dispositivo remoto.');
      }
      send({
        kind: 'proof',
        proof: createLanHandshakeProof(sessionKey, 'responder', initiatorHello, responderHello),
      });
    }

    const authenticatedKey = sessionKey;
    sessionKey = null;
    return authenticatedKey;
  } catch (error) {
    if (sessionKey) destroyLanSessionKey(sessionKey);
    socket.destroy();
    throw error;
  } finally {
    socket.removeListener?.('data', onData);
    socket.removeListener?.('error', onError);
    socket.removeListener?.('close', onClose);
    buffer.fill(0);
    while (waiters.length) waiters.shift()!.reject(new Error('Handshake finalizado.'));
  }
}
