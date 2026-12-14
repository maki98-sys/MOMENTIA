import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import * as FileSystem from 'expo-file-system/legacy';
import { apiRequest } from '../../src/api/client';
import { getCachedSyncSection, refreshAuthorizedSnapshot } from '../../src/storage/sync-pull';
import { AudioRealtimeClient, type AudioConnectionState } from '../../src/audio/audio-realtime';
import { estimateSynchronizedPositionMs } from '../../src/audio/playback-clock';
import { decodeSharedLocalTrack, encodeSharedLocalTrack, matchesSharedLocalTrack, pickLocalAudioTrack, type LocalAudioTrack } from '../../src/audio/local-library';
import { LanAudioPanel } from '../../src/components/lan-audio-panel';

type Space = { id: string; name: string; type: 'EVENT' | 'CIRCLE' | 'COUPLE'; status: string; role: string };
type QueueItem = { id: string; added_by: string; provider_track_reference: string; position: number; state: 'queued' | 'current'; upvotes: number; downvotes: number; vote_score: number };
type Participant = { user_id: string; role: string; display_name: string | null };
type AudioSession = {
  id: string; space_id: string; host_user_id: string; state: 'created' | 'playing' | 'paused' | 'ended';
  updated_at?: string; playback_updated_at?: string; source_provider: string; position_ms: number;
  playback_state: string; server_version: number; current_item_id: string | null;
  queue: QueueItem[]; participants: Participant[];
};
type Account = { id: string };
const connectionLabels: Record<AudioConnectionState, string> = {
  disconnected: 'Desconectado', connecting: 'Conectando…', connected: 'En directo', reconnecting: 'Reconectando…',
};
const formatPosition = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
};

export default function AudioScreen() {
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [selectedSpace, setSelectedSpace] = useState<Space | null>(null);
  const [session, setSession] = useState<AudioSession | null>(null);
  const [userId, setUserId] = useState('');
  const [localTrack, setLocalTrack] = useState<LocalAudioTrack | null>(null);
  const [connection, setConnection] = useState<AudioConnectionState>('disconnected');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [clockNow, setClockNow] = useState(Date.now());
  const realtime = useRef<AudioRealtimeClient | null>(null);
  const previousLocalUri = useRef<string | null>(null);
  const player = useAudioPlayer(localTrack?.uri ?? null, { updateInterval: 500 });
  const playerStatus = useAudioPlayerStatus(player);

  const loadSpaces = useCallback(async () => {
    let offline = false;
    try { await refreshAuthorizedSnapshot(); } catch { offline = true; }
    const rows = await getCachedSyncSection<Space>('spaces');
    const eligible = rows.filter(space => space.status === 'active' && ['EVENT', 'CIRCLE', 'COUPLE'].includes(space.type));
    setSpaces(eligible);
    setSelectedSpace(current => current && eligible.some(row => row.id === current.id) ? current : eligible[0] ?? null);
    try { setUserId((await apiRequest<Account>('/me')).id); }
    catch { if (!offline) setError('No se pudo verificar la cuenta. Conéctate para administrar sesiones.'); }
    if (offline) setError('Sin conexión: puedes consultar tus espacios guardados; las sesiones compartidas necesitan conexión.');
  }, []);

  const refreshSession = useCallback(async (space: Space) => {
    const result = await apiRequest<{ session: AudioSession | null }>(`/spaces/${encodeURIComponent(space.id)}/audio-sessions/active`);
    if (!result.session) { setSession(null); return; }
    setSession(await apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(result.session.id)}`));
  }, []);

  useEffect(() => {
    let active = true;
    void loadSpaces().catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'No se pudieron cargar tus espacios.'); });
    return () => { active = false; };
  }, [loadSpaces]);

  useEffect(() => {
    // Never keep the previous space's playback authority while a new scope is loading.
    setSession(null);
    if (!selectedSpace) return;
    let active = true;
    void (async () => {
      try {
        const result = await apiRequest<{ session: AudioSession | null }>(
          `/spaces/${encodeURIComponent(selectedSpace.id)}/audio-sessions/active`,
        );
        if (!active) return;
        if (!result.session) { setSession(null); return; }
        const detail = await apiRequest<AudioSession>(
          `/audio-sessions/${encodeURIComponent(result.session.id)}`,
        );
        if (active) setSession(detail);
      } catch (reason) {
        if (active) {
          setSession(null);
          setError(reason instanceof Error ? reason.message : 'No se pudo consultar la sesión.');
        }
      }
    })();
    return () => { active = false; };
  }, [selectedSpace?.id]);

  useEffect(() => {
    const previous = previousLocalUri.current;
    if (previous && previous !== localTrack?.uri && FileSystem.cacheDirectory
      && previous.startsWith(FileSystem.cacheDirectory)) {
      void FileSystem.deleteAsync(previous, { idempotent: true }).catch(() => undefined);
    }
    previousLocalUri.current = localTrack?.uri ?? null;
  }, [localTrack?.uri]);

  useEffect(() => {
    void setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' })
      .catch(reason => setError(reason instanceof Error ? reason.message : 'No se pudo configurar el audio del dispositivo.'));
  }, []);

  useEffect(() => {
    if (!session || session.playback_state !== 'playing') return;
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [session?.id, session?.playback_state, session?.playback_updated_at, session?.position_ms]);

  useEffect(() => {
    if (!session) {
      realtime.current?.disconnect(); realtime.current = null; setConnection('disconnected'); return;
    }
    let active = true;
    const sessionId = session.id;
    const client = new AudioRealtimeClient({
      onConnectionState: state => { if (active) setConnection(state); },
      onEvent: event => {
        if (!active || !event.name.startsWith('audio:')) return;
        void apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(sessionId)}`)
          .then(next => { if (active && next.id === sessionId) setSession(next); })
          .catch(() => undefined);
      },
      onError: reason => { if (active) setError(reason.message); },
    });
    realtime.current = client;
    client.join(sessionId);
    return () => {
      active = false;
      client.disconnect();
      if (realtime.current === client) realtime.current = null;
    };
  }, [session?.id]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'No se pudo completar la acción.'); }
    finally { setBusy(false); }
  };

  const current = session?.queue?.find(item => item.id === session.current_item_id)
    ?? session?.queue?.find(item => item.state === 'current');
  const firstQueued = session?.queue?.find(item => item.state === 'queued');
  const isHost = !!session && session.host_user_id === userId;
  const isParticipant = !!session?.participants?.some(person => person.user_id === userId);
  const synchronizedPosition = session ? estimateSynchronizedPositionMs(session, clockNow) : 0;
  const currentSharedTrack = current ? decodeSharedLocalTrack(current.provider_track_reference) : null;
  const localTrackReady = !!current && matchesSharedLocalTrack(localTrack, current.provider_track_reference);

  // Every participant plays their own local copy. The file URI never leaves the phone;
  // only a SHA-256 fingerprint and display metadata are shared through the queue.
  useEffect(() => {
    if (!session || !isParticipant || !current || !localTrackReady || !playerStatus.isLoaded) {
      if (playerStatus.playing) player.pause();
      // Clear lock-screen controls even when playback was already paused.
      player.setActiveForLockScreen(false);
      return;
    }
    const target = estimateSynchronizedPositionMs(session, clockNow) / 1000;
    if (Math.abs(playerStatus.currentTime - target) > 1.25) player.seekTo(Math.max(0, target));
    if (session.playback_state === 'playing') {
      if (!playerStatus.playing) {
        player.setActiveForLockScreen(true, { title: currentSharedTrack?.name ?? 'Música local', artist: 'Momentia Social Audio' });
        player.play();
      }
    } else if (playerStatus.playing) {
      player.pause();
    }
  }, [session?.id, session?.playback_state, session?.playback_updated_at, session?.current_item_id, isParticipant, current?.id, localTrackReady, playerStatus.isLoaded, playerStatus.playing, clockNow]);

  const chooseLocalTrack = () => void run(async () => {
    const picked = await pickLocalAudioTrack();
    if (picked) setLocalTrack(picked);
  });

  const createSession = () => {
    if (!selectedSpace) return;
    void run(async () => {
      await apiRequest(`/spaces/${encodeURIComponent(selectedSpace.id)}/audio-sessions`, {
        method: 'POST', body: JSON.stringify({ sourceProvider: 'device_library' }),
      });
      await refreshSession(selectedSpace);
    });
  };

  const joinSession = () => {
    if (!session) return;
    void run(async () => {
      await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/join`, { method: 'POST' });
      setSession(await apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(session.id)}`));
      realtime.current?.join(session.id);
    });
  };

  const leaveSession = () => {
    if (!session) return;
    void run(async () => {
      player.pause();
      await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/leave`, { method: 'POST' });
      realtime.current?.leave(); setSession(null);
      if (selectedSpace) await refreshSession(selectedSpace);
    });
  };

  const addTrack = () => {
    if (!session || !localTrack) return;
    void run(async () => {
      const trackReference = encodeSharedLocalTrack(localTrack);
      await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/queue`, {
        method: 'POST', body: JSON.stringify({ trackReference }),
      });
      setSession(await apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(session.id)}`));
    });
  };

  const playback = (action: 'play' | 'pause' | 'next' | 'end' | 'seek', currentItemId?: string) => {
    if (!session) return;
    void run(async () => {
      if (action === 'play' && currentItemId) {
        const item = session.queue.find(row => row.id === currentItemId);
        if (item && !matchesSharedLocalTrack(localTrack, item.provider_track_reference)) {
          throw new Error('Selecciona en este teléfono el mismo archivo de audio que aparece en la cola.');
        }
      }
      const positionMs = action === 'seek' ? Math.round(playerStatus.currentTime * 1000) : undefined;
      await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/playback`, {
        method: 'PATCH', body: JSON.stringify({ action, ...(currentItemId ? { currentItemId } : {}), ...(positionMs !== undefined ? { positionMs } : {}), expectedVersion: session.server_version }),
      });
      setSession(await apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(session.id)}`));
    });
  };

  const vote = (item: QueueItem, value: 1 | -1) => {
    if (!session) return;
    void run(async () => {
      await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/queue/${encodeURIComponent(item.id)}/vote`, {
        method: 'POST', body: JSON.stringify({ vote: value }),
      });
      setSession(await apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(session.id)}`));
    });
  };

  const removeTrack = (item: QueueItem) => {
    if (!session || session.host_user_id !== userId) return;
    Alert.alert('Quitar de la cola', '¿Quieres retirar esta pista de la sesión?', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Quitar', style: 'destructive', onPress: () => void run(async () => {
        await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/queue/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        setSession(await apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(session.id)}`));
      }) },
    ]);
  };

  return (
    <ScrollView style={styles.safe} contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>MOMENTIA / SOCIAL AUDIO</Text>
      <Text style={styles.title}>Escuchar en compañía</Text>
      <Text style={styles.subtitle}>Cada teléfono reproduce su propia copia de la música local. Momentia sincroniza la pista, la pausa y la posición, no transmite archivos musicales.</Text>
      <View style={styles.panel}>
        <Text style={styles.sectionTitle}>Elige un espacio</Text>
        {spaces.length === 0 ? <Text style={styles.muted}>No hay espacios activos guardados todavía.</Text> : null}
        <View style={styles.spaceList}>
          {spaces.map(space => <Pressable key={space.id} onPress={() => setSelectedSpace(space)} style={[styles.spaceChip, selectedSpace?.id === space.id && styles.spaceSelected]}>
            <Text style={[styles.spaceText, selectedSpace?.id === space.id && styles.spaceTextSelected]}>{space.name}</Text>
          </Pressable>)}
        </View>
        {selectedSpace && !session ? <>
          <Pressable disabled={busy} onPress={createSession} style={styles.primary}><Text style={styles.primaryText}>Iniciar sesión con música local</Text></Pressable>
          <Text style={styles.note}>Solo propietarios, administradores o moderadores pueden iniciar la sesión.</Text>
        </> : null}
      </View>

      {session ? <View style={styles.panel}>
        <View style={styles.sessionHeader}>
          <View style={{ flex: 1 }}><Text style={styles.sectionTitle}>Sesión activa</Text><Text style={styles.muted}>{selectedSpace?.name ?? 'Espacio compartido'} · {session.state}</Text></View>
          <Text style={connection === 'connected' ? styles.connected : styles.disconnected}>{connectionLabels[connection]}</Text>
        </View>
        {!isParticipant ? <Pressable disabled={busy} onPress={joinSession} style={styles.primary}><Text style={styles.primaryText}>Unirme a la sesión</Text></Pressable> : <>
          <View style={styles.nowPlaying}>
            <Text style={styles.label}>PISTA COMPARTIDA</Text>
            <Text style={styles.trackName}>{currentSharedTrack?.name ?? 'Aún no hay una pista local seleccionada'}</Text>
            <Text style={styles.muted}>{session.playback_state} · {formatPosition(synchronizedPosition)}</Text>
            <Text style={styles.muted}>{localTrackReady ? 'Archivo coincidente en este teléfono' : 'Selecciona el mismo archivo local para reproducir en sincronía'}</Text>
            {playerStatus.isLoaded ? <Text style={styles.muted}>Reproductor local: {formatPosition(playerStatus.currentTime * 1000)} / {formatPosition(playerStatus.duration * 1000)}</Text> : null}
          </View>
          <Pressable disabled={busy} onPress={chooseLocalTrack} style={styles.secondary}><Text style={styles.secondaryText}>{localTrack ? `Cambiar audio · ${localTrack.name}` : 'Elegir música de este teléfono'}</Text></Pressable>
          <Pressable disabled={busy || !localTrack} onPress={addTrack} style={[styles.secondary, (!localTrack || busy) && styles.disabled]}><Text style={styles.secondaryText}>Añadir esta pista a la cola</Text></Pressable>
          {isHost ? <View style={styles.controls}>
            <Pressable disabled={busy || !(current || firstQueued)} onPress={() => playback('play', current?.id ?? firstQueued?.id)} style={styles.control}><Text style={styles.controlText}>Reproducir</Text></Pressable>
            <Pressable disabled={busy} onPress={() => playback('pause')} style={styles.control}><Text style={styles.controlText}>Pausar</Text></Pressable>
            <Pressable disabled={busy} onPress={() => playback('seek')} style={styles.control}><Text style={styles.controlText}>Sincronizar posición</Text></Pressable>
            <Pressable disabled={busy} onPress={() => playback('next')} style={styles.control}><Text style={styles.controlText}>Siguiente</Text></Pressable>
            <Pressable disabled={busy} onPress={() => playback('end')} style={styles.control}><Text style={styles.controlText}>Finalizar</Text></Pressable>
          </View> : null}
          <Text style={styles.sectionTitle}>Cola compartida ({session.queue?.length ?? 0})</Text>
          {(session.queue ?? []).map(item => {
            const track = decodeSharedLocalTrack(item.provider_track_reference);
            return <View key={item.id} style={styles.queueRow}>
              <View style={{ flex: 1 }}><Text style={styles.trackName}>{track?.name ?? 'Referencia no compatible'}</Text><Text style={styles.muted}>{item.state === 'current' ? 'En curso' : 'En espera'} · votos {item.vote_score}</Text></View>
              {item.state === 'queued' ? <><Pressable onPress={() => vote(item, 1)} style={styles.vote}><Text style={styles.voteText}>＋</Text></Pressable><Pressable onPress={() => vote(item, -1)} style={styles.vote}><Text style={styles.voteText}>−</Text></Pressable></> : null}
              {isHost ? <Pressable onPress={() => removeTrack(item)} style={styles.remove}><Text style={styles.removeText}>Quitar</Text></Pressable> : null}
            </View>;
          })}
          <Text style={styles.sectionTitle}>Participantes ({session.participants?.length ?? 0})</Text>
          {(session.participants ?? []).map(person => <Text key={person.user_id} style={styles.participant}>{person.display_name || 'Participante'}{person.role === 'host' ? ' · anfitrión' : ''}</Text>)}
          <Pressable disabled={busy} onPress={leaveSession} style={styles.leave}><Text style={styles.leaveText}>Salir de la sesión</Text></Pressable>
        </>}
      </View> : null}
      {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {busy ? <ActivityIndicator color="#D6E4FF" style={{ marginTop: 16 }} /> : null}
      {selectedSpace && (selectedSpace.type === 'EVENT' || selectedSpace.type === 'CIRCLE')
        ? <LanAudioPanel scope={{ type: selectedSpace.type, id: selectedSpace.id }} title={selectedSpace.name} />
        : null}
      <Pressable onPress={() => selectedSpace && void run(() => refreshSession(selectedSpace))} style={styles.refresh}><Text style={styles.refreshText}>Actualizar estado</Text></Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#10131A' }, content: { padding: 22, paddingTop: 34, paddingBottom: 48 },
  eyebrow: { color: '#98A5BA', fontSize: 10, letterSpacing: 2, fontWeight: '700' }, title: { color: '#FFFFFF', fontSize: 30, fontWeight: '800', marginTop: 10 },
  subtitle: { color: '#AAB4C5', fontSize: 14, lineHeight: 21, marginTop: 8 }, panel: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 18, padding: 16, marginTop: 22 },
  sectionTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginBottom: 10 }, muted: { color: '#AAB4C5', fontSize: 12, lineHeight: 18 },
  spaceList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8, marginBottom: 14 }, spaceChip: { backgroundColor: '#252D3B', borderRadius: 10, paddingVertical: 9, paddingHorizontal: 12, borderWidth: 1, borderColor: '#394457' },
  spaceSelected: { backgroundColor: '#D6E4FF', borderColor: '#D6E4FF' }, spaceText: { color: '#D2D9E5', fontSize: 11, fontWeight: '700' }, spaceTextSelected: { color: '#10131A' },
  primary: { backgroundColor: '#D6E4FF', borderRadius: 12, padding: 14, alignItems: 'center', marginTop: 8 }, primaryText: { color: '#10131A', fontSize: 12, fontWeight: '800' },
  note: { color: '#8290A5', fontSize: 10, lineHeight: 15, marginTop: 12 }, sessionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  connected: { color: '#9BC7A5', fontSize: 10, fontWeight: '800' }, disconnected: { color: '#E5C27B', fontSize: 10, fontWeight: '800' },
  nowPlaying: { backgroundColor: '#252D3B', borderRadius: 13, padding: 14, marginVertical: 12 }, label: { color: '#98A5BA', fontSize: 9, fontWeight: '800', letterSpacing: 1.4, marginBottom: 8 },
  trackName: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', lineHeight: 19 }, secondary: { backgroundColor: '#30394A', padding: 12, borderRadius: 10, alignItems: 'center', marginTop: 8 },
  secondaryText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' }, disabled: { opacity: 0.5 }, controls: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: 16 },
  control: { backgroundColor: '#30394A', paddingVertical: 10, paddingHorizontal: 12, borderRadius: 9 }, controlText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  queueRow: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#30394A' },
  vote: { width: 30, height: 30, borderRadius: 9, backgroundColor: '#30394A', alignItems: 'center', justifyContent: 'center' }, voteText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  remove: { padding: 7 }, removeText: { color: '#F0A09A', fontSize: 10, fontWeight: '700' }, participant: { color: '#D2D9E5', fontSize: 12, paddingVertical: 4 },
  leave: { borderWidth: 1, borderColor: '#A85C5C', padding: 12, borderRadius: 10, alignItems: 'center', marginTop: 18 }, leaveText: { color: '#F0A09A', fontSize: 11, fontWeight: '800' },
  error: { color: '#F0A09A', fontSize: 12, lineHeight: 18, marginTop: 16 }, refresh: { alignSelf: 'center', padding: 14, marginTop: 8 }, refreshText: { color: '#D6E4FF', fontSize: 11, fontWeight: '700' },
});
