import type { Service, ZeroconfError } from 'react-native-zeroconf';

export const MOMENTIA_LAN_SERVICE_TYPE = 'momentia-sync';
export const MOMENTIA_LAN_PROTOCOL = 'tcp';
export const MOMENTIA_LAN_DOMAIN = 'local.';

const PROTOCOL_VERSION = '1';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type LanPeer = {
  instanceId: string;
  name: string;
  address: string;
  port: number;
  protocolVersion: string;
  discoveredAt: number;
};

export type LanDiscoveryErrorCode =
  | 'LOCAL_NETWORK_PERMISSION_DENIED'
  | 'NATIVE_DISCOVERY_UNAVAILABLE'
  | 'DISCOVERY_FAILED';

export type LanDiscoveryError = {
  code: LanDiscoveryErrorCode;
  message: string;
};

export type LanDiscoveryCallbacks = {
  onPeer(peer: LanPeer): void;
  onPeerRemoved?(instanceId: string): void;
  onError?(error: LanDiscoveryError): void;
};

export type LanDiscoverySession = {
  stop(): void;
};

function isPrivateIpv4(address: string): boolean {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
    return false;
  }
  const [a, b] = octets;
  return a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254);
}

function toLanPeer(service: Service): LanPeer | null {
  const instanceId = service.txt?.instanceId;
  const protocolVersion = service.txt?.protocolVersion;
  const address = service.ipv4?.find(isPrivateIpv4);

  if (
    typeof instanceId !== 'string'
    || !UUID_PATTERN.test(instanceId)
    || protocolVersion !== PROTOCOL_VERSION
    || !address
    || !Number.isInteger(service.port)
    || service.port < 1
    || service.port > 65535
  ) {
    return null;
  }

  return {
    instanceId,
    name: service.name.slice(0, 80),
    address,
    port: service.port,
    protocolVersion,
    discoveredAt: Date.now(),
  };
}

function toDiscoveryError(error: unknown): LanDiscoveryError {
  const nativeError = error as Partial<ZeroconfError>;
  if (nativeError?.domain === 'RNZeroconf' && nativeError.code === 'NATIVE_MODULE_UNAVAILABLE') {
    return {
      code: 'NATIVE_DISCOVERY_UNAVAILABLE',
      message: 'El descubrimiento LAN requiere una compilación de desarrollo de MOMENTIA; no está disponible en Expo Go.',
    };
  }
  return {
    code: 'DISCOVERY_FAILED',
    message: error instanceof Error ? error.message : 'No se pudo iniciar el descubrimiento de dispositivos cercanos.',
  };
}

/**
 * Discovers Momentia peers advertising _momentia-sync._tcp on the local network.
 *
 * Discovery is intentionally not authentication: callers must complete the
 * Momentia LAN handshake before sending or receiving any user data.
 */
export async function startLanDiscovery(
  callbacks: LanDiscoveryCallbacks,
): Promise<LanDiscoverySession> {
  let Zeroconf: typeof import('react-native-zeroconf').default;
  try {
    ({ default: Zeroconf } = await import('react-native-zeroconf'));
  } catch {
    throw new Error('El descubrimiento LAN requiere una compilación de desarrollo con el módulo nativo de Bonjour.');
  }

  const zeroconf = new Zeroconf();
  const peers = new Map<string, LanPeer>();
  let stopped = false;

  const unsubscribeResolved = zeroconf.subscribe('resolved', (service) => {
    if (stopped) return;
    const peer = toLanPeer(service);
    if (!peer) return;
    peers.set(service.name, peer);
    callbacks.onPeer(peer);
  });

  const unsubscribeRemove = zeroconf.subscribe('remove', (serviceName) => {
    if (stopped) return;
    const peer = peers.get(serviceName);
    if (!peer) return;
    peers.delete(serviceName);
    callbacks.onPeerRemoved?.(peer.instanceId);
  });

  const unsubscribeError = zeroconf.subscribe('error', (error) => {
    if (stopped) return;
    callbacks.onError?.(toDiscoveryError(error));
  });

  try {
    const permission = await zeroconf.checkLocalNetworkAccess({
      type: MOMENTIA_LAN_SERVICE_TYPE,
      protocol: MOMENTIA_LAN_PROTOCOL,
      request: true,
    });
    if (permission === 'denied') {
      throw new Error('El acceso a la red local está denegado. Actívalo en los ajustes del dispositivo para descubrir otros teléfonos.');
    }
    zeroconf.scan({
      type: MOMENTIA_LAN_SERVICE_TYPE,
      protocol: MOMENTIA_LAN_PROTOCOL,
      domain: MOMENTIA_LAN_DOMAIN,
    });
  } catch (error) {
    stopped = true;
    unsubscribeResolved();
    unsubscribeRemove();
    unsubscribeError();
    zeroconf.stop();
    zeroconf.removeDeviceListeners();
    throw error;
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      unsubscribeResolved();
      unsubscribeRemove();
      unsubscribeError();
      zeroconf.stop();
      zeroconf.removeDeviceListeners();
      peers.clear();
    },
  };
}
