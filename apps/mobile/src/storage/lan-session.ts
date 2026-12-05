import type { LanSecureFrame } from './lan-secure-channel';
import {
  createLanDurableTransferEndpoint,
  type LanDurableTransferEndpoint,
} from './lan-durable-transfer';
import {
  establishLanAuthenticatedConnection,
  type LanAuthorizationScope,
  type LanAuthenticatedConnectionOptions,
} from './lan-authenticated-connection';
import {
  connectLanTcpPeer,
  startLanTcpHost,
  type LanTcpHost,
  type LanTcpSecureConnection,
} from './lan-tcp-transport';

type LanSocket = Parameters<typeof establishLanAuthenticatedConnection>[0]['socket'];

type SharedSessionOptions = {
  instanceId: string;
  expectedPeerInstanceId: string;
  pairingSecret: string;
  scope: LanAuthorizationScope;
  authorize: LanAuthenticatedConnectionOptions['authorize'];
  onFrame(frame: LanSecureFrame): void;
  onClose?: () => void;
  timeoutMs?: number;
  randomBytes?: LanAuthenticatedConnectionOptions['randomBytes'];
};

export type LanAuthenticatedHostOptions = SharedSessionOptions & {
  onConnection(connection: LanTcpSecureConnection): void;
  onError?(error: Error): void;
};

export type LanAuthenticatedHost = {
  port: number;
  stop(): void;
};

/**
 * Starts a Bonjour/TCP host and consumes its QR pairing secret on the first
 * accepted socket. A failed attempt requires a newly generated QR secret;
 * the same pairing credential is never reused for another socket.
 */
export async function startLanAuthenticatedHost(
  options: LanAuthenticatedHostOptions,
): Promise<LanAuthenticatedHost> {
  let pairingSecret: string | null = options.pairingSecret;
  let consumed = false;
  let stopped = false;

  const host: LanTcpHost = await startLanTcpHost({
    instanceId: options.instanceId,
    onConnection(socket) {
      if (stopped || consumed || pairingSecret === null) {
        socket.destroy();
        return;
      }
      consumed = true;
      const secret = pairingSecret;
      pairingSecret = null;

      void establishLanAuthenticatedConnection({
        socket: socket as LanSocket,
        role: 'responder',
        instanceId: options.instanceId,
        expectedPeerInstanceId: options.expectedPeerInstanceId,
        pairingSecret: secret,
        scope: options.scope,
        authorize: options.authorize,
        onFrame: options.onFrame,
        onClose: options.onClose,
        timeoutMs: options.timeoutMs,
        randomBytes: options.randomBytes,
      }).then(options.onConnection).catch(error => {
        options.onError?.(error instanceof Error ? error : new Error('Falló el emparejamiento LAN entrante.'));
      });
    },
    onError: options.onError,
  });

  return {
    port: host.port,
    stop() {
      if (stopped) return;
      stopped = true;
      pairingSecret = null;
      host.stop();
    },
  };
}

export type ConnectLanAuthenticatedPeerOptions = SharedSessionOptions & {
  host: string;
  port: number;
};

/** Connects to a discovered peer and completes the same one-use QR session pipeline. */
export async function connectLanAuthenticatedPeer(
  options: ConnectLanAuthenticatedPeerOptions,
): Promise<LanTcpSecureConnection> {
  const socket = await connectLanTcpPeer(options.host, options.port);
  let pairingSecret: string | null = options.pairingSecret;
  try {
    if (pairingSecret === null) throw new Error('El secreto de emparejamiento LAN ya fue consumido.');
    const secret = pairingSecret;
    pairingSecret = null;
    return await establishLanAuthenticatedConnection({
      socket: socket as LanSocket,
      role: 'initiator',
      instanceId: options.instanceId,
      expectedPeerInstanceId: options.expectedPeerInstanceId,
      pairingSecret: secret,
      scope: options.scope,
      authorize: options.authorize,
      onFrame: options.onFrame,
      onClose: options.onClose,
      timeoutMs: options.timeoutMs,
      randomBytes: options.randomBytes,
    });
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    pairingSecret = null;
  }
}


export type LanDurableSessionOptions = Omit<SharedSessionOptions, 'onFrame'> & {
  getDatabase?: () => Promise<import('expo-sqlite').SQLiteDatabase>;
  onError?(error: Error): void;
  onEndpoint(endpoint: LanDurableTransferEndpoint, connection: LanTcpSecureConnection): void;
};

/**
 * Creates an authenticated host whose application frames are routed through
 * the durable inbox/receipt endpoint. Frames arriving during the handoff are
 * queued until the endpoint is ready; QR pairing and scope authorization stay
 * in the existing authenticated-session pipeline.
 */
export async function startLanDurableAuthenticatedHost(
  options: Omit<LanAuthenticatedHostOptions, 'onFrame' | 'onConnection'> &
    Pick<LanDurableSessionOptions, 'getDatabase' | 'onEndpoint'>,
): Promise<LanAuthenticatedHost> {
  let endpoint: LanDurableTransferEndpoint | null = null;
  let sessionClosed = false;
  let receiveChain = Promise.resolve();
  const queued: LanSecureFrame[] = [];
  const dispatchFrame = (frame: LanSecureFrame) => {
    if (!endpoint) {
      queued.push(frame);
      return;
    }
    // SQLite persistence is asynchronous; serialize frames so manifest/chunk
    // order cannot be overtaken by a later frame on the same TCP stream.
    receiveChain = receiveChain.then(() => endpoint?.receive(frame)).catch(error => {
      options.onError?.(error instanceof Error ? error : new Error('Falló la recepción LAN durable.'));
    });
  };
  return startLanAuthenticatedHost({
    ...options,
    onFrame: dispatchFrame,
    onClose() {
      sessionClosed = true;
      endpoint?.close();
      options.onClose?.();
    },
    onConnection(connection) {
      endpoint = createLanDurableTransferEndpoint({
        connection, scope: options.scope, getDatabase: options.getDatabase,
        onError: options.onError,
      });
      if (sessionClosed) endpoint.close();
      else for (const frame of queued.splice(0)) dispatchFrame(frame);
      options.onEndpoint(endpoint, connection);
    },
  });
}

/** Connects to a QR-paired peer and returns the durable endpoint for sending. */
export async function connectLanDurableAuthenticatedPeer(
  options: LanDurableSessionOptions & { host: string; port: number },
): Promise<{ endpoint: LanDurableTransferEndpoint; connection: LanTcpSecureConnection }> {
  let endpoint: LanDurableTransferEndpoint | null = null;
  let sessionClosed = false;
  let receiveChain = Promise.resolve();
  const queued: LanSecureFrame[] = [];
  const dispatchFrame = (frame: LanSecureFrame) => {
    if (!endpoint) {
      queued.push(frame);
      return;
    }
    receiveChain = receiveChain.then(() => endpoint?.receive(frame)).catch(error => {
      options.onError?.(error instanceof Error ? error : new Error('Falló la recepción LAN durable.'));
    });
  };
  const connection = await connectLanAuthenticatedPeer({
    ...options,
    onFrame: dispatchFrame,
    onClose() {
      sessionClosed = true;
      endpoint?.close();
      options.onClose?.();
    },
  });
  endpoint = createLanDurableTransferEndpoint({
    connection, scope: options.scope, getDatabase: options.getDatabase,
    onError: options.onError,
  });
  if (sessionClosed) endpoint.close();
  else for (const frame of queued.splice(0)) dispatchFrame(frame);
  options.onEndpoint(endpoint, connection);
  return { endpoint, connection };
}
