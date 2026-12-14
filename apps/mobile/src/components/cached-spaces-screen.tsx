import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { getCachedSyncSection, hasCachedSyncSection, pullServerChanges, refreshAuthorizedSnapshot } from '../storage/sync-pull';
import { LanBundleReview } from './lan-bundle-review';
import { LanImportedBundles } from './lan-imported-bundles';
import { CircleDiscovery } from './circle-discovery';

type SpaceRecord = {
  id: string;
  type: 'EVENT' | 'CIRCLE' | 'COUPLE';
  name: string;
  visibility: 'private' | 'unlisted' | 'public';
  status: 'active' | 'archived' | 'closed';
  role: string;
  joined_at?: string | null;
  details?: {
    startsAt?: string | null;
    endsAt?: string | null;
    timezone?: string;
    description?: string | null;
    joinPolicy?: string;
    anniversaryDate?: string | null;
  };
};

type Props = {
  type: SpaceRecord['type'] | 'ALL';
  eyebrow: string;
  title: string;
  description: string;
  emptyTitle: string;
  emptyDescription: string;
  icon: string;
  refreshKey?: number;
};

const visibilityLabel: Record<SpaceRecord['visibility'], string> = {
  private: 'Privado',
  unlisted: 'Por enlace',
  public: 'Público',
};

function formatDate(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export function CachedSpacesScreen(props: Props) {
  const router = useRouter();
  const [spaces, setSpaces] = useState<SpaceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [offline, setOffline] = useState(false);
  const previousRefreshKeyRef = useRef(props.refreshKey);

  const loadCache = useCallback(async () => {
    const rows = await getCachedSyncSection<SpaceRecord>('spaces');
    setSpaces(rows.filter(row => (props.type === 'ALL' || row.type === props.type) && row.status !== 'closed'));
  }, [props.type]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (await hasCachedSyncSection('spaces')) {
        await pullServerChanges();
      } else {
        // A first install may have no change-log entries yet; bootstrap the snapshot explicitly.
        await refreshAuthorizedSnapshot();
      }
      await loadCache();
      setOffline(false);
    } catch {
      setOffline(true);
      // Keep and display the last authorized snapshot when offline or temporarily unavailable.
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, [loadCache]);

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      try {
        const rows = await getCachedSyncSection<SpaceRecord>('spaces');
        if (active) setSpaces(rows.filter(row => (props.type === 'ALL' || row.type === props.type) && row.status !== 'closed'));
      } catch {
        if (active) setOffline(true);
      } finally {
        if (active) setLoading(false);
      }
      if (active) await refresh();
    };
    void initialize();
    return () => { active = false; };
  }, [props.type, refresh]);

  useEffect(() => {
    if (previousRefreshKeyRef.current === props.refreshKey) return;
    previousRefreshKeyRef.current = props.refreshKey;
    void refresh();
  }, [props.refreshKey, refresh]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>{props.eyebrow}</Text>
      <Text style={styles.title}>{props.title}</Text>
      <Text style={styles.description}>{props.description}</Text>
      <View style={styles.toolbar}>
        <Text style={styles.count}>{spaces.length} {spaces.length === 1 ? 'espacio' : 'espacios'}</Text>
        <Pressable accessibilityRole="button" onPress={() => void refresh()} style={styles.refreshButton}>
          {refreshing ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.refreshText}>Actualizar</Text>}
        </Pressable>
      </View>
      {props.type === 'CIRCLE' ? <CircleDiscovery /> : null}
      {offline ? <Text style={styles.notice}>Mostrando la última copia guardada. Se actualizará al recuperar la conexión.</Text> : null}
      {loading ? <ActivityIndicator color="#FFFFFF" style={styles.loader} /> : null}
      {!loading && spaces.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.icon}>{props.icon}</Text>
          <Text style={styles.emptyTitle}>{props.emptyTitle}</Text>
          <Text style={styles.emptyDescription}>{props.emptyDescription}</Text>
        </View>
      ) : null}
      {spaces.map(space => {
        const startsAt = formatDate(space.details?.startsAt);
        return (
          <View key={space.id} style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.spaceName}>{space.name}</Text>
              <Text style={styles.status}>{space.status === 'archived' ? 'Archivado' : 'Activo'}</Text>
            </View>
            <Text style={styles.metadata}>{visibilityLabel[space.visibility] ?? 'Privacidad configurada'} · {space.role}</Text>
            {space.type === 'COUPLE' ? <Pressable
              accessibilityRole="button"
              onPress={() => router.push({ pathname: '/couple-journal/[spaceId]', params: { spaceId: space.id, name: space.name } })}
              style={styles.albumsButton}
            >
              <Text style={styles.albumsButtonText}>Abrir diario privado cifrado  ›</Text>
            </Pressable> : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push({ pathname: '/space/[spaceId]', params: { spaceId: space.id, name: space.name, type: space.type, role: space.role } })}
              style={styles.albumsButton}
            >
              <Text style={styles.albumsButtonText}>Ver álbumes colaborativos  ›</Text>
            </Pressable>
            {startsAt ? <Text style={styles.metadata}>Comienza: {startsAt}</Text> : null}
            {space.details?.description ? <Text style={styles.details}>{space.details.description}</Text> : null}
            {(space.type === 'EVENT' || space.type === 'CIRCLE') ? (
              <>
                <LanBundleReview scope={{ type: space.type, id: space.id }} spaceName={space.name} />
                <LanImportedBundles scope={{ type: space.type, id: space.id }} />
              </>
            ) : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#10131A' },
  content: { paddingHorizontal: 22, paddingTop: 34, paddingBottom: 40 },
  eyebrow: { color: '#98A5BA', fontSize: 10, letterSpacing: 2, fontWeight: '700' },
  title: { color: '#FFFFFF', fontSize: 30, fontWeight: '800', marginTop: 10 },
  description: { color: '#AAB4C5', fontSize: 14, lineHeight: 21, marginTop: 8, maxWidth: 330 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 24, marginBottom: 12 },
  count: { color: '#AAB4C5', fontSize: 12, fontWeight: '700' },
  refreshButton: { minWidth: 88, minHeight: 36, alignItems: 'center', justifyContent: 'center', backgroundColor: '#30394A', borderRadius: 10, paddingHorizontal: 12 },
  refreshText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  notice: { color: '#F0C987', fontSize: 12, lineHeight: 18, marginBottom: 12 },
  loader: { marginTop: 32 },
  emptyCard: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 20, padding: 24, marginTop: 16, minHeight: 220 },
  icon: { fontSize: 34, marginBottom: 14 },
  emptyTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '700', textAlign: 'center' },
  emptyDescription: { color: '#AAB4C5', fontSize: 13, lineHeight: 20, textAlign: 'center', marginTop: 8 },
  card: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 16, padding: 16, marginTop: 10 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  spaceName: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', flex: 1 },
  status: { color: '#B8C5D8', fontSize: 10, fontWeight: '700' },
  metadata: { color: '#98A5BA', fontSize: 11, marginTop: 8, textTransform: 'capitalize' },
  details: { color: '#D2D9E5', fontSize: 13, lineHeight: 19, marginTop: 10 },
  albumsButton: { alignSelf: 'flex-start', marginTop: 13, paddingVertical: 9, paddingHorizontal: 12, borderRadius: 10, backgroundColor: '#30394A' },
  albumsButtonText: { color: '#D6E4FF', fontSize: 11, fontWeight: '800' },
});
