import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Link, useFocusEffect } from 'expo-router';
import { apiRequest } from '../../src/api/client';
import { env } from '../../src/config/env';
import { tokenStore } from '../../src/auth/token-store';

type DigitalAlbumItem = {
  item_id: string; media_asset_id: string; mime_type_detected: string; size_bytes: number;
  width: number | null; height: number | null; caption: string | null; direction: 'sent' | 'received';
  album_id: string; album_name: string; event_id: string; event_name: string; event_type: 'EVENT' | 'COUPLE' | 'CIRCLE';
  event_starts_at: string | null; event_created_at: string; added_at: string;
};
type DigitalAlbumEvent = {
  event_id: string; event_name: string; event_type: 'EVENT' | 'COUPLE' | 'CIRCLE';
  event_owner_id: string; event_starts_at: string | null; event_created_at: string; photo_count: number;
};
type DigitalAlbumResponse = { items: DigitalAlbumItem[]; events: DigitalAlbumEvent[]; total: number; limit: number; nextCursor: { addedAt: string; id: string } | null };

function dateLabel(value?: string | null) {
  if (!value) return 'Fecha no disponible';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Fecha no disponible' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
}
function typeLabel(type: DigitalAlbumEvent['event_type']) {
  return type === 'COUPLE' ? 'En pareja' : type === 'CIRCLE' ? 'Círculo privado' : 'Evento social';
}

function DigitalAlbumPhoto({ assetId, token }: { assetId: string; token: string }) {
  const [useOriginal, setUseOriginal] = useState(false);
  const path = useOriginal
    ? `/media/assets/${encodeURIComponent(assetId)}/content`
    : `/media/assets/${encodeURIComponent(assetId)}/variants/display/content`;
  return (
    <Image
      source={{ uri: `${env.apiUrl}${path}`, headers: { Authorization: `Bearer ${token}` } }}
      style={styles.thumbnail}
      resizeMode="cover"
      onError={() => { if (!useOriginal) setUseOriginal(true); }}
    />
  );
}

export default function DigitalAlbumScreen() {
  const [data, setData] = useState<DigitalAlbumResponse | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [userId, setUserId] = useState('');
  const [filter, setFilter] = useState<'all' | 'sent' | 'received'>('all');
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [result, accessToken, account] = await Promise.all([
        apiRequest<DigitalAlbumResponse>('/me/digital-album?limit=60'),
        tokenStore.get(),
        apiRequest<{ id: string }>('/me'),
      ]);
      setData(result);
      setToken(accessToken);
      setUserId(account.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo cargar tu Álbum Digital.');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  const visibleItems = useMemo(() => (data?.items ?? []).filter(item => filter === 'all' || item.direction === filter), [data?.items, filter]);

  const loadMore = async () => {
    if (!data?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const query = new URLSearchParams({ limit: String(data.limit), cursor: data.nextCursor.addedAt, cursorId: data.nextCursor.id });
      const page = await apiRequest<DigitalAlbumResponse>(`/me/digital-album?${query.toString()}`);
      setData(current => current ? { ...current, items: [...current.items, ...(page.items ?? []).filter(item => !current.items.some(existing => existing.item_id === item.item_id))], nextCursor: page.nextCursor } : page);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudieron cargar más recuerdos.');
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>MOMENTIA / TU BIBLIOTECA</Text>
      <Text style={styles.title}>Álbum Digital</Text>
      <Text style={styles.subtitle}>Tus recuerdos de los eventos, círculos y experiencias en pareja a los que tienes acceso.</Text>
      <View style={styles.summary}>
        <View><Text style={styles.metric}>{data?.total ?? 0}</Text><Text style={styles.metricLabel}>Fotografías</Text></View>
        <View><Text style={styles.metric}>{data?.events.length ?? 0}</Text><Text style={styles.metricLabel}>Eventos y espacios</Text></View>
      </View>
      <Pressable onPress={() => void refresh()} style={styles.refresh}><Text style={styles.refreshText}>Actualizar biblioteca</Text></Pressable>
      <View style={styles.filters}>
        {([{ value: 'all', label: 'Todas' }, { value: 'sent', label: 'Enviadas' }, { value: 'received', label: 'Recibidas' }] as const).map(option => (
          <Pressable key={option.value} onPress={() => setFilter(option.value)} style={[styles.filter, filter === option.value && styles.filterSelected]}><Text style={[styles.filterText, filter === option.value && styles.filterTextSelected]}>{option.label}</Text></Pressable>
        ))}
      </View>
      {loading ? <ActivityIndicator color="#D6E4FF" style={{ marginTop: 24 }} /> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!loading && visibleItems.length === 0 ? <View style={styles.empty}><Text style={styles.emptyTitle}>Todavía no tienes fotografías</Text><Text style={styles.emptyText}>Cuando compartas o recibas fotos en un evento autorizado, aparecerán aquí.</Text></View> : null}
      {visibleItems.map(item => (
        <View key={item.item_id} style={styles.photoRow}>
          {token ? <DigitalAlbumPhoto assetId={item.media_asset_id} token={token} /> : <View style={styles.thumbnail} />}
          <View style={styles.photoDetails}>
            <Text style={styles.eventName}>{item.event_name}</Text>
            <Text style={styles.metadata}>{typeLabel(item.event_type)} · {dateLabel(item.event_starts_at || item.event_created_at)}</Text>
            <Text style={styles.metadata}>{item.direction === 'sent' ? 'Enviada por ti' : 'Recibida'} · {item.album_name}</Text>
            {item.caption ? <Text style={styles.caption} numberOfLines={2}>{item.caption}</Text> : null}
            <Link href={{ pathname: '/space/[spaceId]', params: { spaceId: item.event_id, name: item.event_name, type: item.event_type } }} asChild>
              <Pressable><Text style={styles.openAlbum}>Abrir álbum original ›</Text></Pressable>
            </Link>
          </View>
        </View>
      ))}
      {data?.nextCursor ? <Pressable disabled={loadingMore} onPress={() => void loadMore()} style={styles.loadMore}><Text style={styles.refreshText}>{loadingMore ? 'Cargando…' : 'Cargar más fotografías'}</Text></Pressable> : null}
      <Text style={styles.sectionTitle}>Eventos y espacios</Text>
      {data?.events.map(event => (
        <Link key={event.event_id} href={{ pathname: '/space/[spaceId]', params: { spaceId: event.event_id, name: event.event_name, type: event.event_type } }} asChild>
          <Pressable style={styles.eventRow}>
            <View style={{ flex: 1 }}><Text style={styles.eventName}>{event.event_name}</Text><Text style={styles.metadata}>{typeLabel(event.event_type)} · {dateLabel(event.event_starts_at || event.event_created_at)}</Text></View>
            <Text style={styles.metadata}>{event.photo_count} fotos · {event.event_owner_id === userId ? 'Organizado por ti' : 'Asististe'} ›</Text>
          </Pressable>
        </Link>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#10131A' },
  content: { padding: 20, paddingTop: 34, paddingBottom: 48 },
  eyebrow: { color: '#98A5BA', fontSize: 10, letterSpacing: 2, fontWeight: '700' },
  title: { color: '#FFFFFF', fontSize: 30, fontWeight: '800', marginTop: 10 },
  subtitle: { color: '#AAB4C5', fontSize: 13, lineHeight: 20, marginTop: 8 },
  summary: { flexDirection: 'row', gap: 28, backgroundColor: '#1A202C', borderRadius: 16, padding: 16, marginTop: 20 },
  metric: { color: '#FFFFFF', fontSize: 25, fontWeight: '800' },
  metricLabel: { color: '#98A5BA', fontSize: 10, marginTop: 3 },
  refresh: { alignSelf: 'flex-start', backgroundColor: '#30394A', borderRadius: 10, paddingHorizontal: 13, paddingVertical: 10, marginTop: 12 },
  refreshText: { color: '#D6E4FF', fontSize: 11, fontWeight: '800' },
  filters: { flexDirection: 'row', gap: 7, marginTop: 12 },
  filter: { borderRadius: 9, borderWidth: 1, borderColor: '#30394A', paddingHorizontal: 12, paddingVertical: 8 },
  filterSelected: { backgroundColor: '#D6E4FF', borderColor: '#D6E4FF' },
  filterText: { color: '#AAB4C5', fontSize: 10, fontWeight: '700' },
  filterTextSelected: { color: '#10131A' },
  loadMore: { alignSelf: 'center', backgroundColor: '#30394A', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 12, marginTop: 14 },
  error: { color: '#F0A3A3', marginTop: 16, fontSize: 12 },
  empty: { backgroundColor: '#1A202C', borderRadius: 16, padding: 20, marginTop: 16 },
  emptyTitle: { color: '#FFFFFF', fontWeight: '800', fontSize: 15 },
  emptyText: { color: '#AAB4C5', fontSize: 12, lineHeight: 18, marginTop: 7 },
  photoRow: { flexDirection: 'row', gap: 12, backgroundColor: '#1A202C', borderRadius: 14, padding: 10, marginTop: 10 },
  thumbnail: { width: 88, height: 88, borderRadius: 10, backgroundColor: '#30394A' },
  photoDetails: { flex: 1, justifyContent: 'center' },
  eventName: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },
  metadata: { color: '#98A5BA', fontSize: 10, marginTop: 4 },
  caption: { color: '#D2D9E5', fontSize: 11, marginTop: 5 },
  openAlbum: { color: '#D6E4FF', fontSize: 10, fontWeight: '800', marginTop: 7 },
  sectionTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '800', marginTop: 26, marginBottom: 4 },
  eventRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#1A202C', borderRadius: 12, padding: 14, marginTop: 8 },
});
