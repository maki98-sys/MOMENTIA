import {
  destroyLanSessionKey,
  type LanHandshakeRole,
} from './lan-handshake';
import { performLanSocketHandshake } from './lan-socket-handshake';
import {
  createLanSecureChannel,
  type LanSecureFrame,
  type LanSecureFrameType,
} from './lan-secure-channel';
import {
  attachLanSecureChannelToSocket,
  type LanTcpSecureConnection,
} from './lan-tcp-transport';

type AuthenticatedSocket = Parameters<typeof performLanSocketHandshake>[0]['socket'];

export type LanAuthorizationScope =
  | { type: 'EVENT'; id: string }
  | { type: 'CIRCLE'; id: string }
  | { type: 'ALBUM'; id: string };

export type LanAuthenticatedConnectionOptions = {
  socket: AuthenticatedSocket;
  role: LanHandshakeRole;
  instanceId: string;
  expectedPeerInstanceId: string;
  pairingSecret: string;
  scope: LanAuthorizationScope;
  /**
   * Required authorization gate. Resolve true only when the current user is
   * authorized for this exact object and the paired peer is allowed to receive
   * it. Use server-revalidated permissions when online, or a still-valid
   * locally cached membership policy for an explicitly offline flow.
   * There is intentionally no permissive default.
   */
  authorize(
    peerInstanceId: string,
    scope: LanAuthorizationScope,
  ): Promise<boolean>;
  onFrame(frame: LanSecureFrame): void;
  onClose?: () => void;
  timeoutMs?: number;
};

/**
 * Complete LAN connection pipeline:
 * TCP -> mutual QR/HMAC handshake -> required object authorization ->
 * fresh per-socket AEAD channel -> framed application traffic.
 *
 * The secure channel is never attached before both device authentication and
 * object authorization succeed. The handshake session key is zeroized as soon
 * as the channel derives its directional keys.
 */
export async function establishLanAuthenticatedConnection(
  options: LanAuthenticatedConnectionOptions,
): Promise<LanTcpSecureConnection> {
  const { socket, role, instanceId, expectedPeerInstanceId, pairingSecret, scope } = options;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(scope.id)) {
    socket.destroy();
    throw new Error('El identificador del recurso LAN no es válido.');
  }
  if (typeof options.authorize !== 'function') {
    socket.destroy();
    throw new Error('La conexión LAN requiere autorización explícita del recurso.');
  }

  let sessionKey: Uint8Array | null = null;
  let channel: ReturnType<typeof createLanSecureChannel> | null = null;
  try {
    sessionKey = await performLanSocketHandshake({
      socket,
      role,
      instanceId,
      expectedPeerInstanceId,
      pairingSecret,
      timeoutMs: options.timeoutMs,
    });

    const authorized = await options.authorize(expectedPeerInstanceId, scope);
    if (authorized !== true) {
      throw new Error('El dispositivo no está autorizado para acceder a este recurso Momentia.');
    }

    channel = createLanSecureChannel({
      sessionKey,
      localRole: role,
      initiatorId: role === 'initiator' ? instanceId : expectedPeerInstanceId,
      responderId: role === 'responder' ? instanceId : expectedPeerInstanceId,
    });
    destroyLanSessionKey(sessionKey);
    sessionKey = null;

    return attachLanSecureChannelToSocket(
      socket,
      channel,
      frame => options.onFrame(frame),
      options.onClose,
    );
  } catch (error) {
    if (sessionKey) destroyLanSessionKey(sessionKey);
    channel?.close();
    socket.destroy();
    throw error;
  }
}

export type LanApplicationPayload = {
  type: LanSecureFrameType;
  payload: Uint8Array;
};
