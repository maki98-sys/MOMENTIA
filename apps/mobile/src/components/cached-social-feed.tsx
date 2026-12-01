import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  getCachedSyncSection,
  hasCachedSyncSection,
  pullServerChanges,
  refreshAuthorizedSnapshot,
} from '../storage/sync-pull';

type FeedPost = {
  id: string;
  author_id: string;
  body: string | null;
  media_asset_id: string | null;
  audience: 'public' | 'followers' | 'space' | 'private';
  status: 'published';
  created_at: string;
  published_at: string;
};

const audienceLabel: Record<FeedPost['audience'], string> = {
  public: 'Público',
  followers: 'Seguidores',
  space: 'Comunidad',
  private: 'Privado',
};

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Fecha no disponible';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export function CachedSocialFeed() {
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [offline, setOffline] = useState(false);

  const loadCache = useCallback(async () => {
    const rows = await getCachedSyncSection<FeedPost>('posts');
    setPosts(rows.filter(post => post.status === 'published'));
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (await hasCachedSyncSection('posts')) {
        await pullServerChanges();
      } else {
        // Bootstrap even when a new account has no change-log entries yet.
        await refreshAuthorizedSnapshot();
      }
      await loadCache();
      setOffline(false);
    } catch {
      setOffline(true);
      // Preserve the last server-authorized snapshot for offline reading.
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, [loadCache]);

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      try {
        const rows = await getCachedSyncSection<FeedPost>('posts');
        if (active) setPosts(rows.filter(post => post.status === 'published'));
      } catch {
        if (active) setOffline(true);
      } finally {
        if (active) setLoading(false);
      }
      if (active) await refresh();
    };
    void initialize();
    return () => { active = false; };
  }, [refresh]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>MOMENTIA / SOCIAL</Text>
      <Text style={styles.title}>Tu mundo en imágenes</Text>
      <Text style={styles.description}>
        Comparte momentos, descubre historias y mantente cerca de las personas que te importan.
      </Text>
      <View style={styles.toolbar}>
        <Text style={styles.count}>{posts.length} {posts.length === 1 ? 'publicación' : 'publicaciones'}</Text>
        <Pressable accessibilityRole="button" onPress={() => void refresh()} style={styles.refreshButton}>
          {refreshing
            ? <ActivityIndicator size="small" color="#FFFFFF" />
            : <Text style={styles.refreshText}>Actualizar</Text>}
        </Pressable>
      </View>
      {offline ? (
        <Text style={styles.notice}>
          Sin conexión o servidor temporalmente no disponible. Mostrando la última copia guardada.
        </Text>
      ) : null}
      {loading ? <ActivityIndicator color="#FFFFFF" style={styles.loader} /> : null}
      {!loading && posts.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.icon}>✦</Text>
          <Text style={styles.emptyTitle}>Tu feed está listo para comenzar</Text>
          <Text style={styles.emptyDescription}>
            Aquí aparecerán las publicaciones visibles para tu cuenta. La privacidad se valida en el servidor antes de guardar la copia local.
          </Text>
        </View>
      ) : null}
      {posts.map(post => (
        <View key={post.id} style={styles.postCard}>
          <View style={styles.postHeader}>
            <Text style={styles.author}>Publicación</Text>
            <Text style={styles.audience}>{audienceLabel[post.audience] ?? 'Compartido'}</Text>
          </View>
          <Text style={styles.date}>{formatDate(post.published_at || post.created_at)}</Text>
          {post.body ? <Text style={styles.body}>{post.body}</Text> : null}
          {post.media_asset_id ? (
            <View style={styles.mediaPlaceholder}>
              <Text style={styles.mediaText}>Recuerdo multimedia · disponible en la biblioteca</Text>
            </View>
          ) : null}
        </View>
      ))}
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
  postCard: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 16, padding: 16, marginTop: 12 },
  postHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  author: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  audience: { color: '#98A5BA', fontSize: 10, fontWeight: '700' },
  date: { color: '#98A5BA', fontSize: 11, marginTop: 7 },
  body: { color: '#E8EDF5', fontSize: 14, lineHeight: 21, marginTop: 12 },
  mediaPlaceholder: { backgroundColor: '#252E3D', borderRadius: 10, padding: 13, marginTop: 12 },
  mediaText: { color: '#B8C5D8', fontSize: 12 },
});
