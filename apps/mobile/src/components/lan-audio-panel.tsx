import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import QRCode from 'react-native-qrcode-svg';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { createLanPairingSecret } from '../storage/lan-handshake';
import { startLanDiscovery, type LanDiscoverySession, type LanPeer } from '../storage/lan-discovery';
import { connectLanAuthenticatedPeer, startLanAuthenticatedHost, type LanAuthenticatedHost } from '../storage/lan-session';
import type { LanAuthorizationScope } from '../storage/lan-authenticated-connection';
import type { LanTcpSecureConnection } from '../storage/lan-tcp-transport';
import type { LanSecureFrame } from '../storage/lan-secure-channel';
import { getLanInstanceId } from '../storage/lan-device-identity';
import { decodeLanPairingCode, encodeLanPairingCode } from '../storage/lan-pairing-code';
import { getCachedSyncSection, refreshAuthorizedSnapshot } from '../storage/sync-pull';
import {
  decodeSharedLocalTrack, encodeSharedLocalTrack, matchesSharedLocalTrack,
  pickLocalAudioTrack, type LocalAudioTrack,
} from '../audio/local-library';

type SpaceRow = { id: string; type: 'EVENT'|'CIRCLE'|'COUPLE'; status: string };
type AudioState = {
  sequence: number;
  trackReference: string | null;
  playbackState: 'playing'|'paused';
  positionMs: number;
  sentAt: number;
  receivedAt: number;
};

async function scopeIsActive(scope: LanAuthorizationScope): Promise<boolean> {
  const spaces = await getCachedSyncSection<SpaceRow>('spaces');
  return spaces.some(space => space.id === scope.id && space.type === scope.type && space.status === 'active');
}

function decodeAudioFrame(frame: LanSecureFrame): AudioState | null {
  if (frame.type !== 'control') return null;
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.payload)) as Record<string, unknown>;
    if (value.type !== 'momentia-audio-state' || !Number.isSafeInteger(value.sequence)
      || typeof value.playbackState !== 'string' || !['playing','paused'].includes(value.playbackState)
      || !Number.isFinite(value.positionMs) || Number(value.positionMs) < 0
      || !Number.isFinite(value.sentAt) || Number(value.sentAt) <= 0
      || (value.trackReference !== null && typeof value.trackReference !== 'string')) return null;
    if (value.trackReference !== null && !decodeSharedLocalTrack(value.trackReference)) return null;
    return {
      sequence: Number(value.sequence), trackReference: value.trackReference as string | null,
      playbackState: value.playbackState as 'playing'|'paused', positionMs: Number(value.positionMs),
      sentAt: Number(value.sentAt), receivedAt: Date.now(),
    };
  } catch { return null; }
}

type Props = { scope: LanAuthorizationScope; title: string };

export function LanAudioPanel({ scope, title }: Props) {
  const [instanceId, setInstanceId] = useState('');
  const [peers, setPeers] = useState<LanPeer[]>([]);
  const [selectedPeer, setSelectedPeer] = useState<LanPeer | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [qrPayload, setQrPayload] = useState('');
  const [connected, setConnected] = useState(false);
  const [isHost, setIsHost] = useState(false);
  const [localTrack, setLocalTrack] = useState<LocalAudioTrack | null>(null);
  const [hostState, setHostState] = useState<AudioState>({
    sequence: 0, trackReference: null, playbackState: 'paused', positionMs: 0, sentAt: Date.now(), receivedAt: Date.now(),
  });
  const [remoteState, setRemoteState] = useState<AudioState | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [clockNow, setClockNow] = useState(Date.now());
  const discoveryRef = useRef<LanDiscoverySession | null>(null);
  const hostRef = useRef<LanAuthenticatedHost | null>(null);
  const connectionRef = useRef<LanTcpSecureConnection | null>(null);
  const sequenceRef = useRef(0);
  const scannedRef = useRef(false);
  const player = useAudioPlayer(localTrack?.uri ?? null, { updateInterval: 500 });
  const playerStatus = useAudioPlayerStatus(player);

  useEffect(() => {
    void getLanInstanceId().then(setInstanceId).catch(error => setNotice(error instanceof Error ? error.message : 'No se pudo crear la identidad LAN.'));
    void setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' })
      .catch(error => setNotice(error instanceof Error ? error.message : 'No se pudo configurar el reproductor local.'));
    return () => {
      discoveryRef.current?.stop();
      hostRef.current?.stop();
      connectionRef.current?.close();
    };
  }, []);

  const stopDiscovery = useCallback(() => {
    discoveryRef.current?.stop(); discoveryRef.current = null; setDiscovering(false);
  }, []);

  const authorize = useCallback(async (peerId: string, requested: LanAuthorizationScope) => {
    if (!instanceId || peerId === instanceId || requested.type !== scope.type || requested.id !== scope.id) return false;
    await refreshAuthorizedSnapshot().catch(() => undefined);
    return scopeIsActive(requested);
  }, [instanceId, scope.type, scope.id]);

  const sendState = useCallback((next: Omit<AudioState,'sequence'|'receivedAt'|'sentAt'>) => {
    const now = Date.now();
    const state: AudioState = { ...next, sequence: ++sequenceRef.current, sentAt: now, receivedAt: now };
    setHostState(state);
    try {
      connectionRef.current?.send('control', new TextEncoder().encode(JSON.stringify({
        type: 'momentia-audio-state', sequence: state.sequence, trackReference: state.trackReference,
        playbackState: state.playbackState, positionMs: state.positionMs, sentAt: state.sentAt,
      })));
    } catch (error) { setNotice(error instanceof Error ? error.message : 'No se pudo enviar el control de audio LAN.'); }
  }, []);

  const handleFrame = useCallback((frame: LanSecureFrame) => {
    if (isHost) return;
    const next = decodeAudioFrame(frame);
    if (!next || next.sequence <= sequenceRef.current) return;
    sequenceRef.current = next.sequence;
    setRemoteState(next);
  }, [isHost]);

  const startDiscovery = async () => {
    if (discovering) return;
    setPeers([]); setNotice('Buscando teléfonos Momentia en la red local…');
    try {
      const session = await startLanDiscovery({
        onPeer(peer) { setPeers(current => [...current.filter(item => item.instanceId !== peer.instanceId), peer]); },
        onPeerRemoved(instance) { setPeers(current => current.filter(peer => peer.instanceId !== instance)); },
        onError(error) { setNotice(error.message); },
      });
      discoveryRef.current = session; setDiscovering(true);
      setNotice('Descubrimiento activo. Selecciona el teléfono con el que compartirás música.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'No se pudo iniciar LAN.'); }
  };

  const prepareHost = async (peer: LanPeer) => {
    if (!instanceId) return;
    setBusy(true); setNotice('');
    try {
      hostRef.current?.stop(); hostRef.current = null; connectionRef.current?.close(); connectionRef.current = null;
      await refreshAuthorizedSnapshot().catch(() => undefined);
      if (!await scopeIsActive(scope)) throw new Error('No hay una membresía activa guardada para este espacio.');
      setSelectedPeer(peer);
      const secret = await createLanPairingSecret();
      const host = await startLanAuthenticatedHost({
        instanceId, expectedPeerInstanceId: peer.instanceId, pairingSecret: secret, scope, authorize,
        onFrame: handleFrame,
        onError(error) { setNotice(error.message + ' Genera un QR nuevo.'); hostRef.current?.stop(); hostRef.current = null; setQrPayload(''); },
        onClose() { connectionRef.current = null; setConnected(false); setIsHost(false); setScanning(false); sequenceRef.current = 0; hostRef.current?.stop(); hostRef.current = null; },
        onConnection(connection) {
          connectionRef.current = connection; setConnected(true); setIsHost(true);
          setQrPayload(''); setScanning(false); stopDiscovery();
          const state = hostState;
          sendState({ trackReference: state.trackReference, playbackState: state.playbackState, positionMs: state.positionMs });
          setNotice('Conexión local autenticada y cifrada. El anfitrión controla la reproducción.');
        },
      });
      hostRef.current = host;
      setQrPayload(encodeLanPairingCode({ protocol:'MOMENTIA-LAN-PAIR',version:1,instanceId,secret,scope,port:host.port }));
      setNotice('Muestra el QR únicamente al teléfono elegido. El código se consume en el primer intento.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'No se pudo preparar la sesión de audio LAN.'); }
    finally { setBusy(false); }
  };

  const scanQr = async ({ data }: { data: string }) => {
    if (scannedRef.current || !instanceId) return;
    scannedRef.current = true; setBusy(true); setNotice('Verificando QR y conectando…');
    try {
      const code = decodeLanPairingCode(data, scope);
      const peer = peers.find(item => item.instanceId === code.instanceId);
      if (!peer || peer.port !== code.port) throw new Error('Primero busca el teléfono anfitrión en la misma red y vuelve a escanear.');
      const connection = await connectLanAuthenticatedPeer({
        instanceId, expectedPeerInstanceId: code.instanceId, pairingSecret: code.secret,
        host: peer.address, port: peer.port, scope, authorize, onFrame: handleFrame,
        onClose() { connectionRef.current = null; setConnected(false); setIsHost(false); setScanning(false); sequenceRef.current = 0; setNotice('La sesión de audio LAN se cerró.'); },
      });
      connectionRef.current = connection; setConnected(true); setIsHost(false); setScanning(false); stopDiscovery();
      setNotice('Conectado. Selecciona en este teléfono el mismo archivo de audio que eligió el anfitrión.');
    } catch (error) { scannedRef.current = false; setNotice(error instanceof Error ? error.message : 'No se pudo conectar por LAN.'); }
    finally { setBusy(false); }
  };

  const beginScan = async () => {
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) { setNotice('Necesitas permitir la cámara para escanear el QR.'); return; }
    }
    scannedRef.current = false; setScanning(true); setNotice('Escanea el QR del anfitrión de la sesión.');
  };

  const chooseTrack = async () => {
    setBusy(true);
    try {
      const picked = await pickLocalAudioTrack();
      if (!picked) return;
      setLocalTrack(picked);
      if (isHost) sendState({ trackReference: encodeSharedLocalTrack(picked), playbackState: 'paused', positionMs: 0 });
      setNotice(isHost ? 'Pista local anunciada al teléfono conectado.' : 'Comprueba que la huella coincide con la pista del anfitrión.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'No se pudo seleccionar música local.'); }
    finally { setBusy(false); }
  };

  const currentState = isHost ? hostState : remoteState;
  const sharedTrack = currentState?.trackReference ? decodeSharedLocalTrack(currentState.trackReference) : null;
  const trackReady = !!currentState?.trackReference && matchesSharedLocalTrack(localTrack, currentState.trackReference);
  const synchronizedPosition = currentState
    ? currentState.positionMs + (currentState.playbackState === 'playing' ? Math.max(0, clockNow - currentState.receivedAt) : 0)
    : 0;

  useEffect(() => {
    if (!currentState || !trackReady || !playerStatus.isLoaded) {
      if (playerStatus.playing) player.pause();
      return;
    }
    const target = synchronizedPosition / 1000;
    if (Math.abs(playerStatus.currentTime - target) > 1.2) player.seekTo(Math.max(0, target));
    if (currentState.playbackState === 'playing') {
      player.setActiveForLockScreen(true, { title: sharedTrack?.name ?? 'Música local', artist: 'Momentia Social Audio' });
      if (!playerStatus.playing) player.play();
    } else if (playerStatus.playing) {
      player.pause(); player.setActiveForLockScreen(false);
    }
  }, [currentState?.sequence, trackReady, playerStatus.isLoaded, playerStatus.playing, clockNow, sharedTrack?.name]);

  useEffect(() => {
    if (!currentState || currentState.playbackState !== 'playing') return;
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [currentState?.sequence, currentState?.playbackState]);

  const hostControl = (playbackState: 'playing'|'paused') => {
    if (!isHost || !currentState) return;
    sendState({
      trackReference: currentState.trackReference,
      playbackState,
      positionMs: Math.round(playerStatus.currentTime * 1000),
    });
  };

  const close = () => {
    connectionRef.current?.close(); connectionRef.current = null;
    hostRef.current?.stop(); hostRef.current = null;
    stopDiscovery(); setConnected(false); setIsHost(false); setQrPayload(''); setRemoteState(null);
    setNotice('Sesión LAN cerrada. Para reconectar debes generar un QR nuevo.');
  };

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Social Audio local · {title}</Text>
      <Text style={styles.description}>La música sale de la biblioteca local de cada teléfono. Solo se sincronizan la pista identificada por huella, el estado y la posición; no se envía el archivo musical.</Text>
      {!connected ? <>
        <View style={styles.actions}>
          <Pressable disabled={busy} onPress={() => void startDiscovery()} style={styles.button}><Text style={styles.buttonText}>{discovering ? 'Buscando…' : 'Buscar teléfonos cercanos'}</Text></Pressable>
          <Pressable disabled={busy || peers.length === 0} onPress={() => void beginScan()} style={styles.button}><Text style={styles.buttonText}>Escanear QR</Text></Pressable>
        </View>
        {scanning ? <View style={styles.camera}>
          <CameraView style={StyleSheet.absoluteFill} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={scanQr} />
          <Pressable onPress={() => { setScanning(false); scannedRef.current = false; }} style={styles.cancel}><Text style={styles.buttonText}>Cancelar escaneo</Text></Pressable>
        </View> : null}
        {qrPayload ? <Pressable onPress={close} style={styles.close}><Text style={styles.closeText}>Cancelar QR</Text></Pressable> : null}
        {qrPayload ? <View style={styles.qr}><QRCode value={qrPayload} size={190} backgroundColor="#FFFFFF" color="#10131A" /><Text style={styles.description}>QR de un solo uso para {selectedPeer?.name ?? 'el dispositivo seleccionado'}.</Text></View> : null}
        {peers.map(peer => <View key={peer.instanceId} style={styles.peer}>
          <View style={{flex:1}}><Text style={styles.peerName}>{peer.name}</Text><Text style={styles.peerMeta}>{peer.address}:{peer.port}</Text></View>
          <Pressable disabled={busy || !!qrPayload} onPress={() => void prepareHost(peer)} style={styles.peerButton}><Text style={styles.peerButtonText}>Crear QR</Text></Pressable>
        </View>)}
      </> : <>
        <Text style={styles.connected}>{isHost ? 'Anfitrión local conectado' : 'Conectado al anfitrión'}</Text>
        <Pressable disabled={busy} onPress={() => void chooseTrack()} style={styles.button}><Text style={styles.buttonText}>{localTrack ? 'Cambiar pista local' : 'Elegir música de este teléfono'}</Text></Pressable>
        <Text style={styles.track}>{sharedTrack?.name ?? 'El anfitrión aún no ha seleccionado una pista.'}</Text>
        <Text style={styles.description}>{trackReady ? 'Huella de audio coincidente en este teléfono.' : 'Selecciona exactamente el mismo archivo local para participar.'}</Text>
        <Text style={styles.description}>Posición sincronizada: {Math.floor(synchronizedPosition/1000)} s</Text>
        {isHost ? <View style={styles.actions}>
          <Pressable disabled={!trackReady || busy} onPress={() => hostControl('playing')} style={styles.button}><Text style={styles.buttonText}>Reproducir</Text></Pressable>
          <Pressable disabled={!trackReady || busy} onPress={() => hostControl('paused')} style={styles.button}><Text style={styles.buttonText}>Pausar</Text></Pressable>
          <Pressable disabled={!trackReady || busy} onPress={() => sendState({trackReference:currentState?.trackReference??null,playbackState:'paused',positionMs:Math.round(playerStatus.currentTime*1000)})} style={styles.button}><Text style={styles.buttonText}>Alinear posición</Text></Pressable>
        </View> : null}
        <Pressable onPress={close} style={styles.close}><Text style={styles.closeText}>Salir de la sesión LAN</Text></Pressable>
      </>}
      {!!notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {busy ? <ActivityIndicator color="#D6E4FF" style={{marginTop:10}} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card:{backgroundColor:'#1A202C',borderColor:'#30394A',borderWidth:1,borderRadius:16,padding:15,marginTop:18},
  title:{color:'#FFFFFF',fontSize:15,fontWeight:'800'},
  description:{color:'#AAB4C5',fontSize:10,lineHeight:16,marginTop:7},
  actions:{flexDirection:'row',flexWrap:'wrap',gap:8,marginTop:12},
  button:{backgroundColor:'#D6E4FF',borderRadius:10,padding:12,alignItems:'center',justifyContent:'center',marginTop:9},
  buttonText:{color:'#10131A',fontSize:10,fontWeight:'800'},
  camera:{height:260,overflow:'hidden',borderRadius:12,marginTop:12,backgroundColor:'#000000'},
  cancel:{position:'absolute',bottom:10,alignSelf:'center',backgroundColor:'#D6E4FF',padding:10,borderRadius:8},
  qr:{alignItems:'center',gap:10,padding:12,backgroundColor:'#252D3B',borderRadius:12,marginTop:12},
  peer:{flexDirection:'row',alignItems:'center',gap:10,paddingVertical:9,borderBottomWidth:1,borderBottomColor:'#30394A'},
  peerName:{color:'#FFFFFF',fontSize:11,fontWeight:'700'},peerMeta:{color:'#AAB4C5',fontSize:9,marginTop:3},
  peerButton:{backgroundColor:'#30394A',borderRadius:9,padding:10},peerButtonText:{color:'#FFFFFF',fontSize:10,fontWeight:'700'},
  connected:{color:'#9BC7A5',fontSize:11,fontWeight:'800',marginTop:10},track:{color:'#FFFFFF',fontSize:13,fontWeight:'700',marginTop:12},
  close:{alignSelf:'center',padding:12,marginTop:7},closeText:{color:'#F0A09A',fontSize:10,fontWeight:'700'},
  notice:{color:'#C5D0E0',fontSize:10,lineHeight:15,marginTop:12},
});
