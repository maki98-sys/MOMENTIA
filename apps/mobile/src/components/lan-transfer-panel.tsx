import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../api/client';
import * as FileSystem from 'expo-file-system/legacy';
import { fromByteArray, toByteArray } from 'base64-js';
import { sha256 } from '@noble/hashes/sha256';
import { CameraView, useCameraPermissions } from 'expo-camera';
import QRCode from 'react-native-qrcode-svg';
import { createLanPairingSecret } from '../storage/lan-handshake';
import type { LanTcpSecureConnection } from '../storage/lan-tcp-transport';
import { startLanDiscovery, type LanDiscoverySession, type LanPeer } from '../storage/lan-discovery';
import {
  connectLanDurableAuthenticatedPeer, startLanDurableAuthenticatedHost,
  type LanAuthenticatedHost,
} from '../storage/lan-session';
import type { LanDurableTransferEndpoint } from '../storage/lan-durable-transfer';
import type { LanAuthorizationScope } from '../storage/lan-authenticated-connection';
import { getLanInstanceId } from '../storage/lan-device-identity';
import { decodeLanPairingCode, encodeLanPairingCode } from '../storage/lan-pairing-code';
import { getCachedSyncSection, refreshAuthorizedSnapshot } from '../storage/sync-pull';
import { listMediaDrafts, type MediaDraft } from '../storage/media-drafts';
import { getLocalDatabase } from '../storage/database';
import { listLanResumableSenderTransfers, type LanResumeSession } from '../storage/lan-transfer-resume';

type SpaceRow = { id: string; type: 'EVENT'|'CIRCLE'|'COUPLE'; status: string };
type AlbumRow = { id: string; album_id: string; space_id: string };

async function hasLocalScopeAccess(scope: LanAuthorizationScope): Promise<boolean> {
  const spaces = await getCachedSyncSection<SpaceRow>('spaces');
  if (scope.type === 'ALBUM') {
    const albums = await getCachedSyncSection<AlbumRow>('albums');
    const album = albums.find(row => row.album_id === scope.id);
    return Boolean(album && spaces.some(space => space.id === album.space_id && space.status === 'active'));
  }
  return spaces.some(space => space.id === scope.id && space.type === scope.type && space.status === 'active');
}

async function hasCurrentOrCachedAuthorization(scope: LanAuthorizationScope): Promise<boolean> {
  try {
    await refreshAuthorizedSnapshot();
  } catch (error) {
    if (error instanceof ApiError || !(error instanceof TypeError)) return false;
  }
  return hasLocalScopeAccess(scope);
}

async function createPortableBundle(scope: LanAuthorizationScope): Promise<Record<string, unknown>> {
  if (!await hasCurrentOrCachedAuthorization(scope)) throw new Error('Este dispositivo no tiene una membresía activa en el alcance seleccionado.');
  const [spaces, posts, timeline, albums] = await Promise.all([
    getCachedSyncSection<Record<string, unknown>>('spaces'),
    getCachedSyncSection<Record<string, unknown>>('posts'),
    getCachedSyncSection<Record<string, unknown>>('timeline'),
    getCachedSyncSection<Record<string, unknown>>('albums'),
  ]);
  const sections = scope.type === 'ALBUM'
    ? { albums: albums.filter(row => row.album_id === scope.id) }
    : {
        spaces: spaces.filter(row => row.id === scope.id && row.type === scope.type && row.status === 'active'),
        posts: posts.filter(row => row.space_id === scope.id),
        timeline: timeline.filter(row => row.space_id === scope.id),
        albums: albums.filter(row => row.space_id === scope.id),
      };
  return { protocol: 'MOMENTIA-LAN-BUNDLE', version: 1, scope, sections };
}

const MAX_LAN_PHOTO_BYTES = 5 * 1024 * 1024;
const IMAGE_MIME_TYPES = new Set(['image/jpeg','image/png','image/webp','image/heic','image/heif']);

function stableBundleTransferId(scope: LanAuthorizationScope, bundle: Record<string, unknown>): string {
  const digest = sha256(new TextEncoder().encode(`MOMENTIA-LAN-BUNDLE-V1|${scope.type}|${scope.id}|${JSON.stringify(bundle)}`));
  const bytes = digest.slice(0,16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

function stablePhotoTransferId(scope: LanAuthorizationScope, draftId: string): string {
  const digest = sha256(new TextEncoder().encode(`MOMENTIA-LAN-PHOTO-V1|${scope.type}|${scope.id}|${draftId}`));
  const bytes = digest.slice(0,16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

async function createPhotoBundle(
  scope: LanAuthorizationScope,
  metadataBundle: Record<string, unknown>,
  draft: MediaDraft,
): Promise<Record<string, unknown> | null> {
  if (!draft.local_uri || !draft.mime_type || !IMAGE_MIME_TYPES.has(draft.mime_type)) return null;
  if (scope.type === 'ALBUM' ? draft.target_album_id !== scope.id : draft.target_space_id !== scope.id) return null;
  const info = await FileSystem.getInfoAsync(draft.local_uri);
  if (!info.exists || typeof info.size !== 'number' || info.size < 1 || info.size > MAX_LAN_PHOTO_BYTES) return null;
  const encoded = await FileSystem.readAsStringAsync(draft.local_uri, { encoding: FileSystem.EncodingType.Base64 });
  const bytes = toByteArray(encoded);
  try {
    if (bytes.length !== info.size) return null;
    const digest = fromByteArray(sha256(bytes)).replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
    const targetAlbumId = scope.type === 'ALBUM' ? scope.id : draft.target_album_id ?? null;
    const sections = metadataBundle.sections as Record<string, Array<Record<string, unknown>>>;
    const spaceRow = (sections.spaces ?? []).find(row => row.id === scope.id);
    const albumRows = scope.type === 'ALBUM'
      ? (sections.albums ?? []).slice(0, 1)
      : targetAlbumId ? (sections.albums ?? []).filter(row => row.album_id === targetAlbumId).slice(0, 1) : [];
    if (scope.type !== 'ALBUM' && !spaceRow) return null;
    if (targetAlbumId && !albumRows.some(row => row.album_id === targetAlbumId && row.space_id === (scope.type === 'ALBUM' ? row.space_id : scope.id))) return null;
    return {
      protocol: 'MOMENTIA-LAN-BUNDLE', version: 1, scope,
      sections: scope.type === 'ALBUM'
        ? { albums: albumRows }
        : { spaces: [spaceRow], posts: [], timeline: [], albums: albumRows },
      mediaFiles: [{
        fileName: draft.file_name.replace(/[^A-Za-z0-9 _().-]/g, '_').slice(0,180) || 'momentia-photo',
        mimeType: draft.mime_type, sizeBytes: bytes.length, sha256: digest,
        dataBase64: encoded, capturedAt: draft.captured_at ?? undefined, targetAlbumId,
      }],
    };
  } finally { bytes.fill(0); }
}

type Props = { scope: LanAuthorizationScope; title: string };

export function LanTransferPanel({ scope, title }: Props) {
  const [instanceId, setInstanceId] = useState('');
  const [peers, setPeers] = useState<LanPeer[]>([]);
  const [selectedPeer, setSelectedPeer] = useState<LanPeer | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [qrPayload, setQrPayload] = useState('');
  const [endpoint, setEndpoint] = useState<LanDurableTransferEndpoint | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [resumableTransfers, setResumableTransfers] = useState<LanResumeSession[]>([]);
  const discoveryRef = useRef<LanDiscoverySession | null>(null);
  const hostRef = useRef<LanAuthenticatedHost | null>(null);
  const endpointRef = useRef<LanDurableTransferEndpoint | null>(null);
  const connectionRef = useRef<LanTcpSecureConnection | null>(null);
  const scannedRef = useRef(false);

  useEffect(() => {
    void getLanInstanceId().then(setInstanceId).catch(error => setNotice(error instanceof Error ? error.message : 'No se pudo crear la identidad LAN.'));
    return () => {
      discoveryRef.current?.stop();
      hostRef.current?.stop();
      endpointRef.current?.close();
      connectionRef.current?.close();
    };
  }, []);

  const stopDiscovery = useCallback(() => {
    discoveryRef.current?.stop();
    discoveryRef.current = null;
    setDiscovering(false);
  }, []);

  const authorize = useCallback(async (peerInstanceId: string, requestedScope: LanAuthorizationScope) => {
    if (!instanceId || peerInstanceId === instanceId
      || requestedScope.type !== scope.type || requestedScope.id !== scope.id) return false;
    return hasCurrentOrCachedAuthorization(requestedScope);
  }, [instanceId, scope.type, scope.id]);

  const startDiscovery = async () => {
    if (discovering) return;
    setNotice('Buscando teléfonos Momentia en la misma red local…');
    setPeers([]);
    try {
      const session = await startLanDiscovery({
        onPeer(peer) {
          setPeers(current => [...current.filter(item => item.instanceId !== peer.instanceId), peer]);
        },
        onPeerRemoved(instance) { setPeers(current => current.filter(peer => peer.instanceId !== instance)); },
        onError(error) { setNotice(error.message); },
      });
      discoveryRef.current = session;
      setDiscovering(true);
      setNotice('Descubrimiento activo. Elige el teléfono con el que compartirás.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudo iniciar el descubrimiento LAN.');
    }
  };

  const prepareHost = async (peer: LanPeer) => {
    if (!instanceId) return;
    setBusy(true); setNotice('');
    try {
      hostRef.current?.stop(); hostRef.current = null;
      endpointRef.current?.close(); endpointRef.current = null;
      connectionRef.current?.close(); connectionRef.current = null;
      setEndpoint(null); setQrPayload('');
      if (!await hasCurrentOrCachedAuthorization(scope)) throw new Error('El servidor no confirma el acceso y tampoco hay una membresía local activa.');
      const secret = await createLanPairingSecret();
      const host = await startLanDurableAuthenticatedHost({
        instanceId, expectedPeerInstanceId: peer.instanceId, pairingSecret: secret, scope,
        authorize,
        onError: error => {
          setNotice(error.message + ' Genera un QR nuevo para otro intento.');
          hostRef.current?.stop(); hostRef.current = null; setQrPayload('');
        },
        onClose() {
          endpointRef.current?.close(); endpointRef.current = null;
          connectionRef.current = null; setEndpoint(null);
          hostRef.current?.stop(); hostRef.current = null;
        },
        onEndpoint(endpointValue, connection) {
          endpointRef.current = endpointValue; connectionRef.current = connection; setEndpoint(endpointValue); setQrPayload('');
          setScanning(false); stopDiscovery();
          setNotice('Conexión autenticada y cifrada. Ya puedes enviar el paquete local.');
        },
      });
      hostRef.current = host;
      setSelectedPeer(peer);
      setQrPayload(encodeLanPairingCode({
        protocol: 'MOMENTIA-LAN-PAIR', version: 1, instanceId, secret, scope, port: host.port,
      }));
      setNotice('Muestra este QR solo al teléfono seleccionado. El secreto se consume en el primer intento de conexión.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudo preparar el emparejamiento LAN.');
    } finally { setBusy(false); }
  };

  const scanQr = async ({ data }: { data: string }) => {
    if (scannedRef.current || !instanceId) return;
    scannedRef.current = true;
    setBusy(true); setNotice('Verificando QR y conectando con el teléfono cercano…');
    try {
      const code = decodeLanPairingCode(data, scope);
      const peer = peers.find(item => item.instanceId === code.instanceId);
      if (!peer || peer.port !== code.port) throw new Error('No se encontró el teléfono del QR en la red local. Inicia el descubrimiento y vuelve a escanear.');
      const connected = await connectLanDurableAuthenticatedPeer({
        instanceId, expectedPeerInstanceId: code.instanceId, pairingSecret: code.secret,
        host: peer.address, port: peer.port, scope, authorize,
        onError: error => setNotice(error.message),
        onClose() { setEndpoint(null); endpointRef.current?.close(); endpointRef.current = null; connectionRef.current = null; setNotice('La conexión LAN se cerró.'); },
        onEndpoint(endpointValue, connection) {
          endpointRef.current = endpointValue; connectionRef.current = connection; setEndpoint(endpointValue);
          setScanning(false); stopDiscovery();
          setNotice('Conexión autenticada y cifrada. Ya puedes enviar el paquete local.');
        },
      });
      connectionRef.current = connected.connection;
    } catch (error) {
      scannedRef.current = false;
      setNotice(error instanceof Error ? error.message : 'No se pudo completar el emparejamiento LAN.');
    } finally { setBusy(false); }
  };

  const beginScan = async () => {
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) { setNotice('Necesitas permitir el uso de la cámara para escanear el QR.'); return; }
    }
    scannedRef.current = false;
    setScanning(true);
    setNotice('Escanea el QR del teléfono que va a compartir contigo.');
  };

  const refreshResumableTransfers = useCallback(async () => {
    try {
      const db = await getLocalDatabase();
      setResumableTransfers(await listLanResumableSenderTransfers(db, scope));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudieron consultar las transferencias pendientes.');
    }
  }, [scope.type, scope.id]);

  useEffect(() => {
    if (endpoint) void refreshResumableTransfers();
    else setResumableTransfers([]);
  }, [endpoint, refreshResumableTransfers]);

  const resumeTransfer = async (transferId: string) => {
    if (!endpoint || busy) return;
    setBusy(true);
    setNotice('Consultando qué fragmentos faltan en el otro teléfono…');
    try {
      const receipt = await endpoint.resumeBundle(transferId);
      setNotice(receipt.receipt === 'DUPLICATE'
        ? 'La transferencia ya estaba guardada en el otro teléfono.'
        : 'Transferencia reanudada y confirmada por el otro teléfono.');
      await refreshResumableTransfers();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudo reanudar la transferencia.');
    } finally {
      setBusy(false);
    }
  };

  const sendBundle = async () => {
    if (!endpoint) return;
    setBusy(true); setNotice('Preparando el paquete local y buscando fotografías disponibles…');
    try {
      const bundle = await createPortableBundle(scope);
      const receipt = await endpoint.sendBundle(bundle, async () => stableBundleTransferId(scope, bundle));
      const drafts = await listMediaDrafts();
      let transferred = 0;
      let duplicates = 0;
      let skipped = 0;
      for (const draft of drafts) {
        if (scope.type === 'ALBUM' ? draft.target_album_id !== scope.id : draft.target_space_id !== scope.id) continue;
        const photoBundle = await createPhotoBundle(scope, bundle, draft).catch(() => null);
        if (!photoBundle) { skipped += 1; continue; }
        const photoReceipt = await endpoint.sendBundle(photoBundle, async () => stablePhotoTransferId(scope, draft.draft_id));
        if (photoReceipt.receipt === 'DUPLICATE') duplicates += 1;
        else transferred += 1;
      }
      setNotice(`Paquete de datos ${receipt.receipt === 'DUPLICATE' ? 'ya existente' : 'guardado'}; ${transferred} fotografía(s) original(es) transferida(s), ${duplicates} ya recibida(s). ${skipped ? `${skipped} archivo(s) omitido(s) por formato, tamaño o disponibilidad.` : ''}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'No se pudo transferir el paquete LAN.');
    } finally { setBusy(false); }
  };


  const closeConnection = () => {
    endpointRef.current?.close(); endpointRef.current = null;
    connectionRef.current?.close(); connectionRef.current = null; setEndpoint(null);
    hostRef.current?.stop(); hostRef.current = null; setQrPayload('');
    setSelectedPeer(null); setScanning(false); stopDiscovery();
    setNotice('Sesión LAN cerrada. Para volver a conectar debes generar un QR nuevo.');
  };

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Compartir cerca · LAN</Text>
      <Text style={styles.description}>Transfiere datos y fotografías locales de {title} entre teléfonos en la misma red. Los archivos recibidos quedan como borradores locales y no se publican automáticamente.</Text>
      {!endpoint ? <>
        <View style={styles.actions}>
          <Pressable disabled={busy} onPress={() => void startDiscovery()} style={styles.button}>
            <Text style={styles.buttonText}>{discovering ? 'Buscando…' : 'Buscar teléfonos cercanos'}</Text>
          </Pressable>
          <Pressable disabled={busy || peers.length === 0} onPress={() => void beginScan()} style={styles.button}>
            <Text style={styles.buttonText}>Escanear QR</Text>
          </Pressable>
        </View>
        {scanning ? <View style={styles.camera}>
          <CameraView style={StyleSheet.absoluteFill} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={scanQr} />
          <Pressable onPress={() => { setScanning(false); scannedRef.current = false; }} style={styles.cancelScan}><Text style={styles.buttonText}>Cancelar escaneo</Text></Pressable>
        </View> : null}
        {qrPayload ? <Pressable onPress={closeConnection} style={styles.close}><Text style={styles.closeText}>Cancelar QR y cerrar</Text></Pressable> : null}
        {qrPayload ? <View style={styles.qrPanel}>
          <Text style={styles.description}>QR de un solo uso · {selectedPeer?.name ?? 'Dispositivo seleccionado'}</Text>
          <QRCode value={qrPayload} size={220} backgroundColor="#FFFFFF" color="#10131A" />
          <Text style={styles.qrNote}>No compartas este código con nadie más. Si falla el intento, cierra y genera uno nuevo.</Text>
        </View> : null}
        {peers.map(peer => <View key={peer.instanceId} style={styles.peer}>
          <View style={{ flex: 1 }}><Text style={styles.peerName}>{peer.name}</Text><Text style={styles.peerMeta}>{peer.address}:{peer.port}</Text></View>
          <Pressable disabled={busy || !!qrPayload} onPress={() => void prepareHost(peer)} style={styles.peerButton}>
            <Text style={styles.peerButtonText}>Preparar QR</Text>
          </Pressable>
        </View>)}
      </> : <>
        <Text style={styles.connected}>✓ Conexión autenticada y cifrada</Text>
        {resumableTransfers.length > 0 ? <View style={styles.resumePanel}>
          <Text style={styles.resumeTitle}>Transferencias interrumpidas ({resumableTransfers.length})</Text>
          <Text style={styles.description}>Los fragmentos verificados se conservan en este teléfono. Reanuda tras conectar con el mismo dispositivo receptor.</Text>
          {resumableTransfers.map(item => <View key={item.transferId} style={styles.resumeRow}>
            <View style={{ flex: 1 }}><Text style={styles.peerName}>Transferencia {item.transferId.slice(0, 8)}</Text><Text style={styles.peerMeta}>{item.receivedCount}/{item.chunkCount} fragmentos · {Math.ceil(item.byteLength / 1024)} KB</Text></View>
            <Pressable disabled={busy} onPress={() => void resumeTransfer(item.transferId)} style={styles.peerButton}><Text style={styles.peerButtonText}>Reanudar</Text></Pressable>
          </View>)}
        </View> : null}
        <Pressable disabled={busy} onPress={() => void sendBundle()} style={styles.button}>
          {busy ? <ActivityIndicator color="#10131A" /> : <Text style={styles.buttonText}>Enviar copia local</Text>}
        </Pressable>
        <Pressable onPress={closeConnection} style={styles.close}><Text style={styles.closeText}>Cerrar sesión LAN</Text></Pressable>
      </>}
      {!!notice ? <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 16, padding: 15, marginTop: 18 },
  title: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  description: { color: '#AAB4C5', fontSize: 11, lineHeight: 17, marginTop: 7 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  button: { backgroundColor: '#D6E4FF', borderRadius: 10, padding: 12, alignItems: 'center', justifyContent: 'center', marginTop: 10 },
  buttonText: { color: '#10131A', fontSize: 11, fontWeight: '800' },
  camera: { height: 280, overflow: 'hidden', borderRadius: 12, marginTop: 14, backgroundColor: '#000000' },
  cancelScan: { position: 'absolute', bottom: 10, alignSelf: 'center', backgroundColor: '#D6E4FF', padding: 10, borderRadius: 9 },
  qrPanel: { alignItems: 'center', gap: 12, padding: 14, backgroundColor: '#252D3B', borderRadius: 12, marginTop: 14 },
  qrNote: { color: '#AAB4C5', fontSize: 10, lineHeight: 15, textAlign: 'center' },
  peer: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#30394A' },
  peerName: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' }, peerMeta: { color: '#AAB4C5', fontSize: 10, marginTop: 4 },
  peerButton: { backgroundColor: '#30394A', borderRadius: 9, paddingVertical: 9, paddingHorizontal: 12 }, peerButtonText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  connected: { color: '#9BC7A5', fontSize: 11, fontWeight: '800', marginTop: 12 },
  resumePanel: { marginTop: 12, padding: 10, borderRadius: 10, backgroundColor: '#252D3B' },
  resumeTitle: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  resumeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#30394A' },
  close: { alignSelf: 'center', padding: 12, marginTop: 6 }, closeText: { color: '#F0A09A', fontSize: 10, fontWeight: '700' },
  notice: { color: '#C5D0E0', fontSize: 10, lineHeight: 15, marginTop: 12 },
});
