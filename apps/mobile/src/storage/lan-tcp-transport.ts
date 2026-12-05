import { Buffer } from 'buffer';
import type { LanSecureChannel, LanSecureFrame } from './lan-secure-channel';
import type { LanSecureEnvelope } from './lan-secure-channel';
import {
  encodeLanStreamFrame,
  LanStreamFrameDecoder,
} from './lan-stream-framing';
import {
  MOMENTIA_LAN_DOMAIN,
  MOMENTIA_LAN_PROTOCOL,
  MOMENTIA_LAN_SERVICE_TYPE,
} from './lan-discovery';

const MAX_ACTIVE_PEERS = 4;
const CONNECT_TIMEOUT_MS = 8_000;
const SERVICE_PROTOCOL_VERSION = '1';

type SocketLike = {
  on(event: string, listener: (...args: unknown[]) => void): SocketLike;
  write(data: Buffer): boolean;
  destroy(): void;
};

type ServerLike = {
  on(event: string, listener: (...args: unknown[]) => void): ServerLike;
  listen(options: { port: number; host: string }, callback?: () => void): ServerLike;
  address(): string | { port: number } | null;
  close(callback?: (error?: Error) => void): void;
};

type TcpModule = {
  createConnection(
    options: { host: string; port: number; connectTimeout: number },
    callback?: () => void,
  ): SocketLike;
  createServer(listener: (socket: SocketLike) => void): ServerLike;
};

type ZeroconfLike = {
  publishService(type: string, protocol: string, domain: string, name: string, port: number, txt: Record<string, string>): void;
  unpublishService(name: string): void;
  on(event: string, listener: (error: unknown) => void): void;
  removeDeviceListeners(): void;
};

export type LanTcpFrameHandler = (frame: LanSecureFrame) => void;

export type LanTcpSecureConnection = {
  send(type: 'control' | 'sync' | 'media', payload: Uint8Array): void;
  close(): void;
};

/**
 * Attaches the already-authenticated XChaCha channel to a TCP byte stream.
 * This function must only be called after the out-of-band pairing secret and
 * mutual HMAC proofs have been verified by the handshake layer.
 */
export function attachLanSecureChannelToSocket(
  socket: SocketLike,
  channel: LanSecureChannel,
  onFrame: LanTcpFrameHandler,
  onClose?: () => void,
  onError?: (error: unknown) => void,
): LanTcpSecureConnection {
  const decoder = new LanStreamFrameDecoder();
  let closed = false;
  let blocked = false;
  const queuedWrites: Buffer[] = [];
  let queuedBytes = 0;
  // Bundle chunks use Base64URL, then the encrypted envelope is Base64URL too.
  // 8 MiB therefore expands by roughly (4/3)^2 before framing; keep bounded headroom.
  const MAX_QUEUED_WRITE_BYTES = 15 * 1024 * 1024 + 256 * 1024;

  const flushWrites = () => {
    if (closed || blocked) return;
    while (queuedWrites.length > 0) {
      const next = queuedWrites.shift()!;
      queuedBytes -= next.length;
      blocked = !socket.write(next);
      if (blocked) return;
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    decoder.close();
    queuedWrites.length = 0;
    queuedBytes = 0;
    channel.close();
    socket.destroy();
    onClose?.();
  };

  socket.on('data', (raw) => {
    if (closed) return;
    try {
      const bytes = raw instanceof Uint8Array
        ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        : new Uint8Array(Buffer.from(String(raw), 'utf8'));
      for (const envelope of decoder.push(bytes)) {
        onFrame(channel.decrypt(envelope));
      }
    } catch (error) {
      onError?.(error);
      close();
    }
  });

  socket.on('drain', () => {
    blocked = false;
    flushWrites();
  });

  socket.on('error', () => close());
  socket.on('close', () => {
    if (closed) return;
    closed = true;
    decoder.close();
    queuedWrites.length = 0;
    queuedBytes = 0;
    channel.close();
    onClose?.();
  });

  return {
    send(type, payload) {
      if (closed) throw new Error('La conexión LAN está cerrada.');
      try {
        const envelope: LanSecureEnvelope = channel.encrypt(type, payload);
        const framed = encodeLanStreamFrame(envelope);
        const data = Buffer.from(framed.buffer, framed.byteOffset, framed.byteLength);
        if (blocked || queuedWrites.length > 0) {
          if (queuedBytes + data.length > MAX_QUEUED_WRITE_BYTES) {
            throw new Error('La cola de envío TCP LAN superó el límite de memoria.');
          }
          queuedWrites.push(data);
          queuedBytes += data.length;
          return;
        }
        blocked = !socket.write(data);
      } catch (error) {
        close();
        throw error;
      }
    },
    close,
  };
}

export type LanTcpHostOptions = {
  instanceId: string;
  port?: number;
  onConnection(socket: SocketLike): void;
  onError?(error: Error): void;
};

export type LanTcpHost = {
  port: number;
  stop(): void;
};

/**
 * Starts a bounded TCP listener and publishes only its instance ID and protocol
 * version over Bonjour. No pairing secret or account data is advertised.
 */
export async function startLanTcpHost(options: LanTcpHostOptions): Promise<LanTcpHost> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.instanceId)) {
    throw new Error('El identificador del dispositivo LAN no es válido.');
  }
  const requestedPort = options.port ?? 0;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error('El puerto LAN solicitado no es válido.');
  }

  const [{ default: TcpSocket }, { default: Zeroconf }] = await Promise.all([
    import('react-native-tcp-socket'),
    import('react-native-zeroconf'),
  ]);
  const tcp = TcpSocket as unknown as TcpModule;
  const zeroconf = new Zeroconf() as unknown as ZeroconfLike;
  const active = new Set<SocketLike>();
  let stopped = false;
  const serviceName = `momentia-${options.instanceId}`;

  const server = tcp.createServer((socket) => {
    if (stopped || active.size >= MAX_ACTIVE_PEERS) {
      socket.destroy();
      return;
    }
    active.add(socket);
    socket.on('close', () => active.delete(socket));
    socket.on('error', () => active.delete(socket));
    options.onConnection(socket);
  });

  server.on('error', (error) => {
    options.onError?.(error instanceof Error ? error : new Error('Falló el servidor TCP LAN.'));
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.on('error', (error) => reject(error instanceof Error ? error : new Error('No se pudo iniciar el servidor TCP LAN.')));
    server.listen({ port: requestedPort, host: '0.0.0.0' }, () => {
      const address = server.address();
      if (!address || typeof address === 'string' || !Number.isInteger(address.port) || address.port < 1) {
        reject(new Error('El sistema no devolvió un puerto TCP LAN válido.'));
        return;
      }
      resolve(address.port);
    });
  }).catch((error: unknown) => {
    server.close();
    zeroconf.removeDeviceListeners();
    throw error;
  });

  try {
    zeroconf.publishService(
      MOMENTIA_LAN_SERVICE_TYPE,
      MOMENTIA_LAN_PROTOCOL,
      MOMENTIA_LAN_DOMAIN,
      serviceName,
      port,
      { instanceId: options.instanceId, protocolVersion: SERVICE_PROTOCOL_VERSION },
    );
  } catch (error) {
    server.close();
    zeroconf.removeDeviceListeners();
    throw error;
  }

  return {
    port,
    stop() {
      if (stopped) return;
      stopped = true;
      zeroconf.unpublishService(serviceName);
      for (const socket of active) socket.destroy();
      active.clear();
      server.close();
      zeroconf.removeDeviceListeners();
    },
  };
}

/** Connects to a discovered private IPv4 peer with a bounded connect timeout. */
export async function connectLanTcpPeer(host: string, port: number): Promise<SocketLike> {
  const octets = host.split('.').map(Number);
  const privateAddress = octets.length === 4
    && octets.every(value => Number.isInteger(value) && value >= 0 && value <= 255)
    && (octets[0] === 10
      || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
      || (octets[0] === 192 && octets[1] === 168)
      || (octets[0] === 169 && octets[1] === 254));
  if (!privateAddress || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('El destino TCP debe ser una dirección IPv4 privada y un puerto válido.');
  }

  const { default: TcpSocket } = await import('react-native-tcp-socket');
  const tcp = TcpSocket as unknown as TcpModule;
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = tcp.createConnection({ host, port, connectTimeout: CONNECT_TIMEOUT_MS }, () => {
      if (settled) return;
      settled = true;
      resolve(socket);
    });
    socket.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error('No se pudo conectar con el dispositivo LAN.'));
    });
  });
}
