import { createLanSecureChannel } from './lan-secure-channel';
import type { LanSecureFrame } from './lan-secure-channel';
import {
  destroyLanSessionKey,
  type LanRandomBytes,
  type LanSessionKey,
} from './lan-handshake';
import { performLanSocketHandshake } from './lan-socket-handshake';
import {
  attachLanSecureChannelToSocket,
  type LanTcpFrameHandler,
  type LanTcpSecureConnection,
  type SocketLike,
} from './lan-tcp-transport';

export type LanAuthenticatedConnectionOptions = {
  socket: SocketLike;
  role: 'initiator' | 'responder';
  instanceId: string;
  expectedPeerInstanceId: string;
  pairingSecret: string;
  /** Must check the selected event/circle/album share against server-authoritative permissions. */
  authorizePeer(peerInstanceId: string): boolean | Promise<boolean>;
  onFrame: LanTcpFrameHandler;
  onClose?: () => void;
  onPairingSecretConsumed?: () => void;
  timeoutMs?: number;
  randomBytes?: LanRandomBytes;
};

/**
 * Completes mutual QR authentication, checks the caller's object-scoped
 * authorization policy, derives a fresh AEAD channel, and only then attaches
 * application framing. No application frame is accepted before all gates pass.
 */
export async function establishLanAuthenticatedConnection(
  options: LanAuthenticatedConnectionOptions,
): Promise<LanTcpSecureConnection> {
  const {
    socket, role, instanceId, expectedPeerInstanceId, pairingSecret,
    authorizePeer, onFrame, onClose, onPairingSecretConsumed, timeoutMs, randomBytes,
  } = options;
  let sessionKey: LanSessionKey | null = null;
  let connection: LanTcpSecureConnection | null = null;
  let pairingSecretConsumed = false;
  const consumePairingSecret = () => {
    if (pairingSecretConsumed) return;
    pairingSecretConsumed = true;
    onPairingSecretConsumed?.();
  };

  try {
    sessionKey = await performLanSocketHandshake({
      socket,
      role,
      instanceId,
      expectedPeerInstanceId,
      pairingSecret,
      timeoutMs,
      randomBytes,
    });
    consumePairingSecret();
    const authorized = await authorizePeer(expectedPeerInstanceId);
    if (!authorized) {
      throw new Error('El dispositivo está emparejado, pero no tiene autorización para este contenido.');
    }

    const initiatorId = role === 'initiator' ? instanceId : expectedPeerInstanceId;
    const responderId = role === 'responder' ? instanceId : expectedPeerInstanceId;
    const channel = createLanSecureChannel({
      sessionKey,
      localRole: role,
      initiatorId,
      responderId,
    });
    destroyLanSessionKey(sessionKey);
    sessionKey = null;

    connection = attachLanSecureChannelToSocket(socket, channel, onFrame, onClose);
    return connection;
  } catch (error) {
    connection?.close();
    socket.destroy();
    throw error;
  } finally {
    if (sessionKey) destroyLanSessionKey(sessionKey);
    consumePairingSecret();
  }
}

export type { LanSecureFrame };
