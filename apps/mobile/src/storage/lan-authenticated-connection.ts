import {
  destroyLanSessionKey,
  type LanHandshakeRole,
  type LanRandomBytes,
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
  onPeerIdentity?: (peerInstanceId: string) => void;
  onClose?: () => void;
  timeoutMs?: number;
  randomBytes?: LanRandomBytes;
};

const AUTHORIZATION_MARKER = 'MOMENTIA-LAN-SCOPE-AUTH-V1';

/**
 * Complete LAN connection pipeline:
 * TCP -> mutual QR/HMAC handshake -> local object authorization ->
 * fresh per-socket AEAD channel -> mutual scope-authorization acknowledgement.
 *
 * The channel is not exposed to application code until both devices have
 * approved the exact same object scope. The handshake session key is zeroized
 * as soon as the channel derives its directional keys.
 */
export async function establishLanAuthenticatedConnection(
  options: LanAuthenticatedConnectionOptions,
): Promise<LanTcpSecureConnection> {
  const { socket, role, instanceId, expectedPeerInstanceId, pairingSecret, scope } = options;
  const timeoutMs = options.timeoutMs ?? 8000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30_000) {
    socket.destroy();
    throw new Error('El tiempo límite de autorización LAN debe estar entre 500 y 30000 ms.');
  }
  if (!['EVENT', 'CIRCLE', 'ALBUM'].includes(scope.type)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(scope.id)) {
    socket.destroy();
    throw new Error('El identificador del recurso LAN no es válido.');
  }
  if (typeof options.authorize !== 'function') {
    socket.destroy();
    throw new Error('La conexión LAN requiere autorización explícita del recurso.');
  }

  let authenticatedPeerInstanceId = expectedPeerInstanceId;
  let sessionKey: Uint8Array | null = null;
  let channel: ReturnType<typeof createLanSecureChannel> | null = null;
  let connection: LanTcpSecureConnection | null = null;
  let authorizationTimer: ReturnType<typeof setTimeout> | null = null;
  let acknowledged = false;
  try {
    sessionKey = await performLanSocketHandshake({
      socket,
      role,
      instanceId,
      expectedPeerInstanceId,
      pairingSecret,
      timeoutMs,
      randomBytes: options.randomBytes,
      onPeerIdentity(peerInstanceId) {
        authenticatedPeerInstanceId = peerInstanceId;
        options.onPeerIdentity?.(peerInstanceId);
      },
    });

    const authorized = await new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('La comprobación de permisos LAN agotó el tiempo límite.'));
      }, timeoutMs);
      Promise.resolve()
        .then(() => options.authorize(authenticatedPeerInstanceId, scope))
        .then(value => {
          clearTimeout(timer);
          resolve(value);
        }, error => {
          clearTimeout(timer);
          reject(error);
        });
    });
    if (authorized !== true) {
      throw new Error('El dispositivo no está autorizado para acceder a este recurso Momentia.');
    }

    channel = createLanSecureChannel({
      sessionKey,
      localRole: role,
      initiatorId: role === 'initiator' ? instanceId : authenticatedPeerInstanceId,
      responderId: role === 'responder' ? instanceId : authenticatedPeerInstanceId,
    });
    destroyLanSessionKey(sessionKey);
    sessionKey = null;

    let resolveAuthorization!: () => void;
    let rejectAuthorization!: (error: Error) => void;
    const authorizationAck = new Promise<void>((resolve, reject) => {
      resolveAuthorization = resolve;
      rejectAuthorization = reject;
    });

    connection = attachLanSecureChannelToSocket(
      socket,
      channel,
      frame => {
        if (!acknowledged) {
          if (frame.type !== 'control') {
            connection?.close();
            rejectAuthorization(new Error('Se recibió contenido LAN antes de autorizar el recurso.'));
            return;
          }
          try {
            const message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.payload)) as {
              marker?: string;
              type?: string;
              id?: string;
            };
            if (
              message.marker !== AUTHORIZATION_MARKER
              || message.type !== scope.type
              || message.id !== scope.id
            ) {
              throw new Error('El dispositivo remoto no autorizó el mismo recurso Momentia.');
            }
            acknowledged = true;
            if (authorizationTimer) clearTimeout(authorizationTimer);
            resolveAuthorization();
            return;
          } catch (error) {
            connection?.close();
            rejectAuthorization(error instanceof Error ? error : new Error('Falló la autorización mutua LAN.'));
            return;
          }
        }
        options.onFrame(frame);
      },
      () => {
        options.onClose?.();
        if (!acknowledged) rejectAuthorization(new Error('El socket se cerró antes de confirmar la autorización mutua.'));
      },
      error => {
        rejectAuthorization(error instanceof Error ? error : new Error('Falló la validación del frame cifrado LAN.'));
      },
    );

    authorizationTimer = setTimeout(() => {
      connection?.close();
      rejectAuthorization(new Error('La autorización mutua del recurso LAN agotó el tiempo límite.'));
    }, timeoutMs);

    const authorizationMessage = new TextEncoder().encode(JSON.stringify({
      marker: AUTHORIZATION_MARKER,
      type: scope.type,
      id: scope.id,
    }));
    connection.send('control', authorizationMessage);
    await authorizationAck;
    return connection;
  } catch (error) {
    if (authorizationTimer) clearTimeout(authorizationTimer);
    if (sessionKey) destroyLanSessionKey(sessionKey);
    connection?.close();
    channel?.close();
    socket.destroy();
    throw error;
  }
}

export type LanApplicationPayload = {
  type: LanSecureFrameType;
  payload: Uint8Array;
};
