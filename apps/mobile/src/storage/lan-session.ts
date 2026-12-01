import type { LanSecureFrame } from './lan-secure-channel';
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
