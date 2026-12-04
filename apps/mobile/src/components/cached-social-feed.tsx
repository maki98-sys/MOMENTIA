import { useCallback, useEffect, useState } from 'react';
import { Link } from 'expo-router';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '../api/client';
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

type PublicProfile = {
  id: string;
  displayName: string;
  bio: string | null;
  avatarMediaId: string | null;
};

type OwnProfile = {
  user_id: string;
  display_name: string | null;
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

function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0] ?? '').join('').toUpperCase() || 'M';
}

export function CachedSocialFeed() {
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [profiles, setProfiles] = useState<Record<string, PublicProfile>>({});
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [ownDisplayName, setOwnDisplayName] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [offline, setOffline] = useState(false);

  const loadCache = useCallback(async () => {
    const [rows, ownProfile] = await Promise.all([
      getCachedSyncSection<FeedPost>('posts'),
      getCachedSyncSection<OwnProfile>('profile'),
    ]);
    setPosts(rows.filter(post => post.status === 'published'));
    const own = ownProfile[0];
    setCurrentUserId(own?.user_id ?? null);
    setOwnDisplayName(own?.display_name ?? null);
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (await hasCachedSyncSection('posts')) {
        await pullServerChanges();
      } else {
        await refreshAuthorizedSnapshot();
      }
      await loadCache();
      setOffline(false);
    } catch {
      setOffline(true);
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, [loadCache]);

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      try {
        const [rows, ownProfile] = await Promise.all([
          getCachedSyncSection<FeedPost>('posts'),
          getCachedSyncSection<OwnProfile>('profile'),
        ]);
        if (active) {
          setPosts(rows.filter(post => post.status === 'published'));
          const own = ownProfile[0];
          setCurrentUserId(own?.user_id ?? null);
          setOwnDisplayName(own?.display_name ?? null);
        }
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

  useEffect(() => {
    let active = true;
    const authorIds = [...new Set(posts.slice(0, 20).map(post => post.author_id))]
      .filter(id => id && id !== currentUserId)
      .slice(0, 15);
    if (!authorIds.length || offline) return () => { active = false; };

    void Promise.all(authorIds.map(async id => {
      try {
        return await apiRequest<PublicProfile>(`/users/${encodeURIComponent(id)}/profile`);
      } catch {
        // Profile privacy and block rules are enforced by the API. A hidden
        // profile intentionally falls back to a neutral label in the feed.
        return null;
      }
    })).then(results => {
      if (!active) return;
      setProfiles(previous => {
        const next = { ...previous };
        for (const profile of results) {
          if (profile?.id && profile.displayName) next[profile.id] = profile;
        }
        return next;
      });
    });
    return () => { active = false; };
  }, [posts, currentUserId, offline]);

  const visiblePosts = posts.slice(0, 20);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.headingRow}>
        <View style={styles.headingCopy}>
          <Text style={styles.eyebrow}>MOMENTIA / SOCIAL</Text>
          <Text style={styles.title}>Tu mundo en imágenes</Text>
        </View>
        <Link href="/profile" style={styles.profileLink}>Mi perfil</Link>
      </View>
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
      {visiblePosts.map(post => {
        const isOwn = post.author_id === currentUserId;
        const authorName = isOwn
          ? ownDisplayName || 'Tú'
          : profiles[post.author_id]?.displayName || 'Mi comunidad';
        return (
          <View key={post.id} style={styles.postCard}>
            <View style={styles.postHeader}>
              <View style={styles.authorGroup}>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{initials(authorName)}</Text>
                </View>
                <View style={styles.authorDetails}>
                  <Text style={styles.author}>{authorName}</Text>
                  <Text style={styles.date}>{formatDate(post.published_at || post.created_at)}</Text>
                </View>
              </View>
              <Text style={styles.audience}>{audienceLabel[post.audience] ?? 'Compartido'}</Text>
            </View>
            {post.body ? <Text style={styles.body}>{post.body}</Text> : null}
            {post.media_asset_id ? (
              <View style={styles.mediaPlaceholder}>
                <Text style={styles.mediaText}>Recuerdo multimedia · contenido protegido</Text>
              </View>
            ) : null}
          </View>
        );
      })}
      {posts.length > visiblePosts.length ? (
        <Text style={styles.moreHint}>Mostrando las 20 publicaciones más recientes.</Text>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#10131A' },
  content: { paddingHorizontal: 22, paddingTop: 34, paddingBottom: 40 },
  eyebrow: { color: '#98A5BA', fontSize: 10, letterSpacing: 2, fontWeight: '700' },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  headingCopy: { flex: 1 },
  profileLink: { color: '#D6E4FF', fontSize: 12, fontWeight: '800', paddingVertical: 9, paddingHorizontal: 12, backgroundColor: '#252E3D', borderRadius: 10 },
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
  authorGroup: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#30394A', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#E8EDF5', fontSize: 12, fontWeight: '800' },
  authorDetails: { flex: 1 },
  author: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  date: { color: '#98A5BA', fontSize: 10, marginTop: 3 },
  audience: { color: '#98A5BA', fontSize: 10, fontWeight: '700' },
  body: { color: '#E8EDF5', fontSize: 14, lineHeight: 21, marginTop: 13 },
  mediaPlaceholder: { backgroundColor: '#252E3D', borderRadius: 10, padding: 13, marginTop: 12 },
  mediaText: { color: '#B8C5D8', fontSize: 12 },
  moreHint: { color: '#98A5BA', fontSize: 11, textAlign: 'center', marginTop: 18 },
});
