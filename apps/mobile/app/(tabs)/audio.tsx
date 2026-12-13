import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '../../src/api/client';
import { getCachedSyncSection, refreshAuthorizedSnapshot } from '../../src/storage/sync-pull';
import { AudioRealtimeClient, type AudioConnectionState } from '../../src/audio/audio-realtime';
import { estimateSynchronizedPositionMs } from '../../src/audio/playback-clock';

type Space = { id: string; name: string; type: 'EVENT' | 'CIRCLE' | 'COUPLE'; status: string; role: string };
type QueueItem = { id: string; added_by: string; provider_track_reference: string; position: number; state: 'queued' | 'current'; upvotes: number; downvotes: number; vote_score: number };
type Participant = { user_id: string; role: string; display_name: string | null };
type AudioSession = {
  id: string; space_id: string; host_user_id: string; state: 'created' | 'playing' | 'paused' | 'ended';
  updated_at?: string;
  playback_updated_at?: string;
  source_provider: string; position_ms: number; playback_state: string; server_version: number;
  current_item_id: string | null; queue: QueueItem[]; participants: Participant[];
};
type Account = { id: string };

function formatPlaybackPosition(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}

const connectionLabels: Record<AudioConnectionState, string> = {
  disconnected: 'Desconectado', connecting: 'Conectando…', connected: 'En directo', reconnecting: 'Reconectando…',
};

export default function AudioScreen() {
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [selectedSpace, setSelectedSpace] = useState<Space | null>(null);
  const [session, setSession] = useState<AudioSession | null>(null);
  const [userId, setUserId] = useState('');
  const [trackReference, setTrackReference] = useState('');
  const [provider, setProvider] = useState<'external' | 'spotify' | 'apple_music' | 'youtube_music'>('external');
  const [connection, setConnection] = useState<AudioConnectionState>('disconnected');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [clockNow, setClockNow] = useState(Date.now());
  const realtime = useRef<AudioRealtimeClient | null>(null);

  const loadSpaces = useCallback(async () => {
    setError('');
    let snapshotUnavailable = false;
    try {
      await refreshAuthorizedSnapshot();
    } catch {
      // Keep the last authorized local snapshot available when the network is down.
      snapshotUnavailable = true;
    }

    const rows = await getCachedSyncSection<Space>('spaces');
    const eligible = rows.filter(space => space.status === 'active' && ['EVENT', 'CIRCLE', 'COUPLE'].includes(space.type));
    setSpaces(eligible);
    if (!selectedSpace && eligible.length) setSelectedSpace(eligible[0]);

    try {
      const account = await apiRequest<Account>('/me');
      setUserId(account.id);
    } catch {
      // A cached space list is still useful offline; privileged controls remain unavailable
      // until the account can be verified against the server again.
      if (!snapshotUnavailable) setError('No se pudo verificar tu cuenta. Conéctate para administrar sesiones.');
    }

    if (snapshotUnavailable) {
      setError('Sin conexión: se muestran tus espacios guardados. Las sesiones de Social Audio necesitan conexión.');
    }
  }, [selectedSpace]);

  const refreshSession = useCallback(async (space: Space) => {
    const result = await apiRequest<{ session: AudioSession | null }>(`/spaces/${encodeURIComponent(space.id)}/audio-sessions/active`);
    setSession(result.session);
    if (result.session) {
      const full = await apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(result.session.id)}`);
      setSession(full);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void loadSpaces().catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'No se pudieron cargar tus espacios.'); });
    return () => { active = false; };
  }, [loadSpaces]);

  useEffect(() => {
    if (!selectedSpace) { setSession(null); return; }
    let active = true;
    void refreshSession(selectedSpace).catch(reason => {
      if (active) {
        setSession(null);
        const message = reason instanceof Error ? reason.message : 'No se pudo consultar Social Audio.';
        setError(message);
      }
    });
    return () => { active = false; };
  }, [selectedSpace, refreshSession]);

  useEffect(() => {
    if (!session || session.playback_state !== 'playing') return;
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [session?.id, session?.playback_state, session?.playback_updated_at, session?.position_ms]);

  useEffect(() => {
    if (!session) {
      realtime.current?.disconnect();
      realtime.current = null;
      setConnection('disconnected');
      return;
    }
    const client = new AudioRealtimeClient({
      onConnectionState: setConnection,
      onEvent: event => {
        if (event.name.startsWith('audio:')) {
          void apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(session.id)}`)
            .then(setSession)
            .catch(() => undefined);
        }
      },
      onError: reason => setError(reason.message),
    });
    realtime.current = client;
    client.join(session.id);
    return () => {
      client.disconnect();
      if (realtime.current === client) realtime.current = null;
    };
  }, [session?.id]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'No se pudo completar la acción.'); }
    finally { setBusy(false); }
  };

  const createSession = () => {
    if (!selectedSpace) return;
    void run(async () => {
      const created = await apiRequest<AudioSession>(`/spaces/${encodeURIComponent(selectedSpace.id)}/audio-sessions`, {
        method: 'POST', body: JSON.stringify({ sourceProvider: provider }),
      });
      await refreshSession(selectedSpace);
    });
  };

  const joinSession = () => {
    if (!session) return;
    void run(async () => {
      await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/join`, { method: 'POST' });
      const fresh = await apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(session.id)}`);
      setSession(fresh);
      realtime.current?.join(session.id);
    });
  };

  const leaveSession = () => {
    if (!session) return;
    void run(async () => {
      await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/leave`, { method: 'POST' });
      realtime.current?.leave();
      setSession(null);
      if (selectedSpace) await refreshSession(selectedSpace);
    });
  };

  const addTrack = () => {
    if (!session || !trackReference.trim()) return;
    void run(async () => {
      await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/queue`, {
        method: 'POST', body: JSON.stringify({ trackReference: trackReference.trim() }),
      });
      setTrackReference('');
      setSession(await apiRequest<AudioSession>(`/audio-sessions/${encodeURIComponent(session.id)}`));
    });
  };

  const playback = (action: 'play' | 'pause' | 'next' | 'end', currentItemId?: string) => {
    if (!session) return;
    void run(async () => {
      await apiRequest(`/audio-sessions/${encodeURIComponent(session.id)}/playback`, {
        method: 'PATCH', body: JSON.stringify({ action, ...(currentItemId ? { currentItemId } : {}), expectedVersion: session.server_version }),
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

  const isHost = !!session && session.host_user_id === userId;
  const isParticipant = !!session?.participants?.some(person => person.user_id === userId);
  const current = session?.queue?.find(item => item.id === session.current_item_id) ?? session?.queue?.find(item => item.state === 'current');
  const synchronizedPosition = session ? estimateSynchronizedPositionMs(session, clockNow) : 0;

  return (
    <ScrollView style={styles.safe} contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>MOMENTIA / SOCIAL AUDIO</Text>
      <Text style={styles.title}>Escuchar en compañía</Text>
      <Text style={styles.subtitle}>Organiza una sesión en uno de tus espacios, comparte una cola y vota por lo que sigue.</Text>

      <View style={styles.panel}>
        <Text style={styles.sectionTitle}>Elige un espacio</Text>
        {spaces.length === 0 ? <Text style={styles.muted}>No hay espacios activos guardados todavía. Crea o abre un evento o círculo y vuelve aquí.</Text> : null}
        <View style={styles.spaceList}>
          {spaces.map(space => (
            <Pressable key={space.id} onPress={() => setSelectedSpace(space)} style={[styles.spaceChip, selectedSpace?.id === space.id && styles.spaceSelected]}>
              <Text style={[styles.spaceText, selectedSpace?.id === space.id && styles.spaceTextSelected]}>{space.name}</Text>
            </Pressable>
          ))}
        </View>
        {selectedSpace && !session ? <>
          <Text style={styles.label}>SERVICIO DE REFERENCIA</Text>
          <View style={styles.spaceList}>
            {(['external', 'spotify', 'apple_music', 'youtube_music'] as const).map(value => (
              <Pressable key={value} onPress={() => setProvider(value)} style={[styles.providerChip, provider === value && styles.spaceSelected]}>
                <Text style={[styles.spaceText, provider === value && styles.spaceTextSelected]}>{value === 'apple_music' ? 'Apple Music' : value === 'youtube_music' ? 'YouTube Music' : value === 'spotify' ? 'Spotify' : 'Externo'}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable disabled={busy} onPress={createSession} style={styles.primary}><Text style={styles.primaryText}>{busy ? 'Creando…' : 'Iniciar sesión de audio'}</Text></Pressable>
          <Text style={styles.note}>Solo propietarios, administradores o moderadores pueden iniciar una sesión. La selección del proveedor no reproduce música ni concede acceso a cuentas externas.</Text>
        </> : null}
      </View>

      {session ? <View style={styles.panel}>
        <View style={styles.sessionHeader}>
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionTitle}>Sesión activa</Text>
            <Text style={styles.muted}>{selectedSpace?.name ?? 'Espacio compartido'} · {session.state}</Text>
          </View>
          <Text style={connection === 'connected' ? styles.connected : styles.disconnected}>{connectionLabels[connection]}</Text>
        </View>
        {!isParticipant ? <Pressable disabled={busy} onPress={joinSession} style={styles.primary}><Text style={styles.primaryText}>Unirme a la sesión</Text></Pressable> : <>
          <View style={styles.nowPlaying}>
            <Text style={styles.label}>SONANDO / SELECCIONADO</Text>
            <Text style={styles.trackName}>{current?.provider_track_reference ?? 'Aún no hay una pista seleccionada'}</Text>
            <Text style={styles.muted}>Proveedor: {session.source_provider} · {session.playback_state}</Text>
            <Text style={styles.muted}>Posición de referencia compartida: {formatPlaybackPosition(synchronizedPosition)}</Text>
          </View>
          {isHost ? <View style={styles.controls}>
            <Pressable disabled={busy} onPress={() => playback('play', current?.id ?? session.queue.find(item => item.state === 'queued')?.id)} style={styles.control}><Text style={styles.controlText}>Reproducir estado</Text></Pressable>
            <Pressable disabled={busy} onPress={() => playback('pause')} style={styles.control}><Text style={styles.controlText}>Pausar</Text></Pressable>
            <Pressable disabled={busy} onPress={() => playback('next')} style={styles.control}><Text style={styles.controlText}>Siguiente</Text></Pressable>
            <Pressable disabled={busy} onPress={() => playback('end')} style={styles.control}><Text style={styles.controlText}>Finalizar</Text></Pressable>
          </View> : null}
          <Text style={styles.sectionTitle}>Añadir a la cola</Text>
          <TextInput value={trackReference} onChangeText={setTrackReference} placeholder="Referencia o enlace de la pista" placeholderTextColor="#8290A5" style={styles.input} autoCapitalize="none" editable={!busy} />
          <Pressable disabled={busy || !trackReference.trim()} onPress={addTrack} style={[styles.secondary, (!trackReference.trim() || busy) && styles.disabled]}><Text style={styles.secondaryText}>Añadir pista</Text></Pressable>
          <Text style={styles.note}>La cola guarda referencias del proveedor. Para reproducir contenido se necesita integrar un SDK o enlace autorizado; esta pantalla no extrae ni retransmite audio protegido.</Text>
          <Text style={styles.sectionTitle}>Cola compartida ({session.queue?.length ?? 0})</Text>
          {(session.queue ?? []).map(item => (
            <View key={item.id} style={styles.queueRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.trackName}>{item.provider_track_reference}</Text>
                <Text style={styles.muted}>{item.state === 'current' ? 'En curso' : 'En espera'} · votos {item.vote_score}</Text>
              </View>
              {item.state === 'queued' ? <>
                <Pressable onPress={() => vote(item, 1)} style={styles.vote}><Text style={styles.voteText}>＋</Text></Pressable>
                <Pressable onPress={() => vote(item, -1)} style={styles.vote}><Text style={styles.voteText}>−</Text></Pressable>
              </> : null}
              {isHost ? <Pressable onPress={() => removeTrack(item)} style={styles.remove}><Text style={styles.removeText}>Quitar</Text></Pressable> : null}
            </View>
          ))}
          <Text style={styles.sectionTitle}>Participantes ({session.participants?.length ?? 0})</Text>
          {(session.participants ?? []).map(person => <Text key={person.user_id} style={styles.participant}>{person.display_name || 'Participante'}{person.role === 'host' ? ' · anfitrión' : ''}</Text>)}
          <Pressable disabled={busy} onPress={leaveSession} style={styles.leave}><Text style={styles.leaveText}>Salir de la sesión</Text></Pressable>
        </>}
      </View> : null}

      {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {busy ? <ActivityIndicator color="#D6E4FF" style={{ marginTop: 16 }} /> : null}
      <Pressable onPress={() => selectedSpace && void run(() => refreshSession(selectedSpace))} style={styles.refresh}><Text style={styles.refreshText}>Actualizar estado</Text></Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#10131A' },
  content: { padding: 22, paddingTop: 34, paddingBottom: 48 },
  eyebrow: { color: '#98A5BA', fontSize: 10, letterSpacing: 2, fontWeight: '700' },
  title: { color: '#FFFFFF', fontSize: 30, fontWeight: '800', marginTop: 10 },
  subtitle: { color: '#AAB4C5', fontSize: 14, lineHeight: 21, marginTop: 8 },
  panel: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 18, padding: 16, marginTop: 22 },
  sectionTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginBottom: 10 },
  muted: { color: '#AAB4C5', fontSize: 12, lineHeight: 18 },
  spaceList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8, marginBottom: 14 },
  spaceChip: { backgroundColor: '#252D3B', borderRadius: 10, paddingVertical: 9, paddingHorizontal: 12, borderWidth: 1, borderColor: '#394457' },
  providerChip: { backgroundColor: '#252D3B', borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10, borderWidth: 1, borderColor: '#394457' },
  spaceSelected: { backgroundColor: '#D6E4FF', borderColor: '#D6E4FF' },
  spaceText: { color: '#D2D9E5', fontSize: 11, fontWeight: '700' },
  spaceTextSelected: { color: '#10131A' },
  label: { color: '#98A5BA', fontSize: 9, fontWeight: '800', letterSpacing: 1.4, marginTop: 10, marginBottom: 8 },
  primary: { backgroundColor: '#D6E4FF', borderRadius: 12, padding: 14, alignItems: 'center', marginTop: 8 },
  primaryText: { color: '#10131A', fontSize: 12, fontWeight: '800' },
  note: { color: '#8290A5', fontSize: 10, lineHeight: 15, marginTop: 12 },
  sessionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  connected: { color: '#9BC7A5', fontSize: 10, fontWeight: '800' },
  disconnected: { color: '#E5C27B', fontSize: 10, fontWeight: '800' },
  nowPlaying: { backgroundColor: '#252D3B', borderRadius: 13, padding: 14, marginVertical: 12 },
  trackName: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', lineHeight: 19 },
  controls: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  control: { backgroundColor: '#30394A', paddingVertical: 10, paddingHorizontal: 12, borderRadius: 9 },
  controlText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  input: { minHeight: 46, borderRadius: 10, borderWidth: 1, borderColor: '#394457', backgroundColor: '#252D3B', paddingHorizontal: 12, color: '#FFFFFF', fontSize: 12 },
  secondary: { backgroundColor: '#30394A', padding: 12, borderRadius: 10, alignItems: 'center', marginTop: 8 },
  secondaryText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  disabled: { opacity: 0.5 },
  queueRow: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#30394A' },
  vote: { width: 30, height: 30, borderRadius: 9, backgroundColor: '#30394A', alignItems: 'center', justifyContent: 'center' },
  voteText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  remove: { padding: 7 },
  removeText: { color: '#F0A09A', fontSize: 10, fontWeight: '700' },
  participant: { color: '#D2D9E5', fontSize: 12, paddingVertical: 4 },
  leave: { borderWidth: 1, borderColor: '#A85C5C', padding: 12, borderRadius: 10, alignItems: 'center', marginTop: 18 },
  leaveText: { color: '#F0A09A', fontSize: 11, fontWeight: '800' },
  error: { color: '#F0A09A', fontSize: 12, lineHeight: 18, marginTop: 16 },
  refresh: { alignSelf: 'center', padding: 14, marginTop: 8 },
  refreshText: { color: '#D6E4FF', fontSize: 11, fontWeight: '700' },
});
