import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'expo-router';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '../api/client';
import { ProtectedFeedMedia } from './protected-feed-media';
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
  reaction_count?: number;
  comment_count?: number;
};

type PublicProfile = {
  id: string;
  displayName: string;
  bio: string | null;
  avatarMediaId: string | null;
};

type CachedReaction = { target_type: 'post' | 'comment'; target_id: string; reaction_type: string };

type FeedComment = { id: string; post_id: string; author_id: string; body: string; created_at: string; display_name?: string | null };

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
  const [reactionCounts, setReactionCounts] = useState<Record<string, number>>({});
  const [reacted, setReacted] = useState<Record<string, boolean>>({});
  const [commentCounts, setCommentCounts] = useState<Record<string, number>>({});
  const [expandedComments, setExpandedComments] = useState<Record<string, boolean>>({});
  const [comments, setComments] = useState<Record<string, FeedComment[]>>({});
  const [commentsLoading, setCommentsLoading] = useState<Record<string, boolean>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [busyPost, setBusyPost] = useState<string | null>(null);
  const [following, setFollowing] = useState<Record<string, boolean>>({});
  const followOverridesRef = useRef<Map<string, boolean>>(new Map());
  const followingHydrationInFlightRef = useRef(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [commentEditDraft, setCommentEditDraft] = useState('');
  const [busyCommentId, setBusyCommentId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadCache = useCallback(async () => {
    const [rows, ownProfile, reactions] = await Promise.all([
      getCachedSyncSection<FeedPost>('posts'),
      getCachedSyncSection<OwnProfile>('profile'),
      getCachedSyncSection<CachedReaction>('reactions'),
    ]);
    setPosts(rows.filter(post => post.status === 'published'));
    setReacted(Object.fromEntries(reactions.filter(reaction => reaction.target_type === 'post').map(reaction => [reaction.target_id, true])));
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
        const [rows, ownProfile, reactions] = await Promise.all([
          getCachedSyncSection<FeedPost>('posts'),
          getCachedSyncSection<OwnProfile>('profile'),
          getCachedSyncSection<CachedReaction>('reactions'),
        ]);
        if (active) {
          setPosts(rows.filter(post => post.status === 'published'));
          setReacted(Object.fromEntries(reactions.filter(reaction => reaction.target_type === 'post').map(reaction => [reaction.target_id, true])));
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

  const toggleReaction = async (post: FeedPost) => {
    if (offline || busyPost) return;
    setActionError(null);
    setBusyPost(post.id);
    const wasReacted = !!reacted[post.id];
    setReacted(previous => ({ ...previous, [post.id]: !wasReacted }));
    setReactionCounts(previous => ({ ...previous, [post.id]: Math.max(0, (previous[post.id] ?? post.reaction_count ?? 0) + (wasReacted ? -1 : 1)) }));
    try {
      if (wasReacted) await apiRequest(`/posts/${encodeURIComponent(post.id)}/reactions`, { method: 'DELETE' });
      else await apiRequest(`/posts/${encodeURIComponent(post.id)}/reactions`, { method: 'POST', body: JSON.stringify({ reaction: 'like' }) });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'No se pudo guardar tu reacción.');
      setReacted(previous => ({ ...previous, [post.id]: wasReacted }));
      setReactionCounts(previous => ({ ...previous, [post.id]: Math.max(0, (previous[post.id] ?? 0) + (wasReacted ? 1 : -1)) }));
    } finally { setBusyPost(null); }
  };

  const toggleComments = async (post: FeedPost) => {
    const opening = !expandedComments[post.id];
    setExpandedComments(previous => ({ ...previous, [post.id]: opening }));
    if (!opening || offline || comments[post.id] || commentsLoading[post.id]) return;
    setCommentsLoading(previous => ({ ...previous, [post.id]: true }));
    try {
      const rows = await apiRequest<FeedComment[]>(`/posts/${encodeURIComponent(post.id)}/comments`);
      setComments(previous => ({ ...previous, [post.id]: rows }));
      setCommentCounts(previous => ({ ...previous, [post.id]: rows.length }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'No se pudieron cargar los comentarios.');
    } finally {
      setCommentsLoading(previous => ({ ...previous, [post.id]: false }));
    }
  };

  const sendComment = async (post: FeedPost) => {
    const body = (commentDrafts[post.id] ?? '').trim();
    if (!body || body.length > 3000 || busyPost || offline) return;
    setActionError(null);
    setBusyPost(post.id);
    try {
      const created = await apiRequest<FeedComment>(`/posts/${encodeURIComponent(post.id)}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
      const ownName = ownDisplayName || 'Tú';
      setComments(previous => ({ ...previous, [post.id]: [...(previous[post.id] ?? []), { ...created, display_name: ownName }] }));
      setCommentCounts(previous => ({ ...previous, [post.id]: (previous[post.id] ?? post.comment_count ?? 0) + 1 }));
      setCommentDrafts(previous => ({ ...previous, [post.id]: '' }));
      setExpandedComments(previous => ({ ...previous, [post.id]: true }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'No se pudo enviar el comentario.');
      // Keep the draft so the user can retry without losing text.
    } finally { setBusyPost(null); }
  };

  const saveCommentEdit = async (comment: FeedComment) => {
    const body = commentEditDraft.trim();
    if (!body || body.length > 3000 || busyCommentId) return;
    setActionError(null);
    setBusyCommentId(comment.id);
    try {
      const updated = await apiRequest<FeedComment>(`/comments/${encodeURIComponent(comment.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ body }),
      });
      setComments(previous => ({
        ...previous,
        [comment.post_id]: (previous[comment.post_id] ?? []).map(item => item.id === comment.id ? { ...item, ...updated } : item),
      }));
      setEditingCommentId(null);
      setCommentEditDraft('');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'No se pudo actualizar el comentario.');
      // Keep the edited text in the field so the user can retry.
    } finally {
      setBusyCommentId(null);
    }
  };

  const deleteComment = (comment: FeedComment) => {
    if (busyCommentId) return;
    Alert.alert('Eliminar comentario', 'Esta acción no se puede deshacer.', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Eliminar', style: 'destructive', onPress: () => {
        void (async () => {
          setActionError(null);
          setBusyCommentId(comment.id);
          try {
            await apiRequest(`/comments/${encodeURIComponent(comment.id)}`, { method: 'DELETE' });
            setComments(previous => ({
              ...previous,
              [comment.post_id]: (previous[comment.post_id] ?? []).filter(item => item.id !== comment.id),
            }));
            setCommentCounts(previous => ({ ...previous, [comment.post_id]: Math.max(0, (previous[comment.post_id] ?? 1) - 1) }));
          } catch (error) {
            setActionError(error instanceof Error ? error.message : 'No se pudo eliminar el comentario.');
          } finally {
            setBusyCommentId(null);
          }
        })();
      } },
    ]);
  };

  const toggleFollow = async (userId: string) => {
    if (offline || busyPost) return;
    setActionError(null);
    setBusyPost(userId);
    const wasFollowing = !!following[userId];
    // Preserve this action only if a server snapshot is currently in flight.
    if (followingHydrationInFlightRef.current) {
      followOverridesRef.current.set(userId, !wasFollowing);
    }
    setFollowing(previous => ({ ...previous, [userId]: !wasFollowing }));
    try {
      await apiRequest(`/users/${encodeURIComponent(userId)}/follow`, { method: wasFollowing ? 'DELETE' : 'POST' });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'No se pudo actualizar el seguimiento.');
      if (followingHydrationInFlightRef.current) {
        followOverridesRef.current.set(userId, wasFollowing);
      }
      setFollowing(previous => ({ ...previous, [userId]: wasFollowing }));
    } finally { setBusyPost(null); }
  };

  useEffect(() => {
    let active = true;
    if (offline) return () => { active = false; };
    followingHydrationInFlightRef.current = true;
    void apiRequest<{ users: Array<{ userId: string }> }>('/me/following?limit=50')
      .then(result => {
        if (!active) return;
        const accepted = Object.fromEntries(result.users.map(user => [user.userId, true]));
        const overrides = new Map(followOverridesRef.current);
        followOverridesRef.current.clear();
        followingHydrationInFlightRef.current = false;
        setFollowing(previous => {
          const next = { ...accepted };
          for (const [userId, isFollowing] of overrides) {
            if (isFollowing) next[userId] = true;
            else delete next[userId];
          }
          return next;
        });
      })
      .catch(() => {
        if (!active) return;
        followOverridesRef.current.clear();
        followingHydrationInFlightRef.current = false;
        // Keep the last known follow state if the connection is temporarily unavailable.
      });
    return () => {
      active = false;
      followingHydrationInFlightRef.current = false;
    };
  }, [offline]);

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
      {actionError ? <Text accessibilityRole="alert" style={styles.actionError}>{actionError}</Text> : null}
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
              <View style={styles.headerActions}>{!isOwn ? <Pressable accessibilityRole="button" accessibilityLabel={following[post.author_id] ? `Dejar de seguir a ${authorName}` : `Seguir a ${authorName}`} disabled={offline || busyPost === post.author_id} onPress={() => void toggleFollow(post.author_id)} style={styles.followButton}><Text style={styles.followText}>{following[post.author_id] ? 'Siguiendo' : '＋ Seguir'}</Text></Pressable> : null}<Text style={styles.audience}>{audienceLabel[post.audience] ?? 'Compartido'}</Text></View>
            </View>
            {post.body ? <Text style={styles.body}>{post.body}</Text> : null}
            <View style={styles.postActions}><Pressable accessibilityRole="button" accessibilityLabel={reacted[post.id] ? 'Quitar me gusta de esta publicación' : 'Me gusta esta publicación'} disabled={offline || busyPost === post.id} onPress={() => void toggleReaction(post)} style={styles.actionButton}><Text style={[styles.actionText, reacted[post.id] && styles.actionActive]}>{reacted[post.id] ? '♥ Me gusta' : '♡ Me gusta'} · {reactionCounts[post.id] ?? post.reaction_count ?? 0}</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel={commentsLoading[post.id] ? 'Cargando comentarios' : expandedComments[post.id] ? 'Ocultar comentarios' : 'Mostrar comentarios'} disabled={!!commentsLoading[post.id]} onPress={() => void toggleComments(post)} style={styles.actionButton}><Text style={styles.actionText}>Comentar · {commentCounts[post.id] ?? post.comment_count ?? 0}</Text></Pressable></View>
            {expandedComments[post.id] ? <View style={styles.commentPanel}>{commentsLoading[post.id] ? <ActivityIndicator color="#D6E4FF" /> : null}{(comments[post.id] ?? []).map(comment => <View key={comment.id} style={styles.commentRow}><Text style={styles.commentAuthor}>{comment.display_name || 'Miembro'}</Text>{editingCommentId === comment.id ? <><TextInput value={commentEditDraft} onChangeText={setCommentEditDraft} maxLength={3000} multiline style={styles.commentInput} editable={busyCommentId !== comment.id}/><View style={styles.commentManage}><Pressable accessibilityRole="button" accessibilityLabel="Cancelar edición del comentario" onPress={() => { setEditingCommentId(null); setCommentEditDraft(''); }}><Text style={styles.commentManageText}>Cancelar</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel="Guardar cambios del comentario" disabled={busyCommentId === comment.id || !commentEditDraft.trim()} onPress={() => void saveCommentEdit(comment)}><Text style={styles.commentManageText}>{busyCommentId === comment.id ? 'Guardando…' : 'Guardar'}</Text></Pressable></View></> : <><Text style={styles.commentBody}>{comment.body}</Text>{comment.author_id === currentUserId ? <View style={styles.commentManage}><Pressable accessibilityRole="button" accessibilityLabel="Editar mi comentario" onPress={() => { setEditingCommentId(comment.id); setCommentEditDraft(comment.body); }}><Text style={styles.commentManageText}>Editar</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel="Eliminar mi comentario" disabled={busyCommentId === comment.id} onPress={() => deleteComment(comment)}><Text style={styles.commentManageText}>{busyCommentId === comment.id ? 'Eliminando…' : 'Eliminar'}</Text></Pressable></View> : null}</>}</View>)}<TextInput value={commentDrafts[post.id] ?? ''} onChangeText={value => setCommentDrafts(previous => ({ ...previous, [post.id]: value }))} placeholder="Escribe un comentario…" placeholderTextColor="#8290A5" multiline maxLength={3000} style={styles.commentInput} editable={!offline && busyPost !== post.id}/><Pressable accessibilityRole="button" accessibilityLabel="Enviar comentario" disabled={offline || busyPost === post.id || !(commentDrafts[post.id] ?? '').trim()} onPress={() => void sendComment(post)} style={styles.sendComment}><Text style={styles.sendCommentText}>{busyPost === post.id ? 'Enviando…' : 'Enviar comentario'}</Text></Pressable></View> : null}
            {post.media_asset_id ? (
              <ProtectedFeedMedia assetId={post.media_asset_id} />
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
  actionError: { color: '#F0A09A', fontSize: 12, lineHeight: 18, marginBottom: 12 },
  loader: { marginTop: 32 },
  emptyCard: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 20, padding: 24, marginTop: 16, minHeight: 220 },
  icon: { fontSize: 34, marginBottom: 14 },
  emptyTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '700', textAlign: 'center' },
  emptyDescription: { color: '#AAB4C5', fontSize: 13, lineHeight: 20, textAlign: 'center', marginTop: 8 },
  postCard: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 16, padding: 16, marginTop: 12 },
  postHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  headerActions: { alignItems: 'flex-end', gap: 6 },
  followButton: { backgroundColor: '#30394A', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8 },
  followText: { color: '#D6E4FF', fontSize: 10, fontWeight: '800' },
  authorGroup: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#30394A', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#E8EDF5', fontSize: 12, fontWeight: '800' },
  authorDetails: { flex: 1 },
  author: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  date: { color: '#98A5BA', fontSize: 10, marginTop: 3 },
  audience: { color: '#98A5BA', fontSize: 10, fontWeight: '700' },
  body: { color: '#E8EDF5', fontSize: 14, lineHeight: 21, marginTop: 13 },
  postActions: { flexDirection: 'row', gap: 10, borderTopWidth: 1, borderTopColor: '#30394A', marginTop: 14, paddingTop: 11 },
  actionButton: { paddingVertical: 5, paddingHorizontal: 8, borderRadius: 8, backgroundColor: '#252E3D' },
  actionText: { color: '#B8C5D8', fontSize: 11, fontWeight: '700' },
  actionActive: { color: '#F2A6B4' },
  commentPanel: { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#30394A' },
  commentRow: { paddingVertical: 6 },
  commentAuthor: { color: '#D6E4FF', fontSize: 10, fontWeight: '800' },
  commentBody: { color: '#E8EDF5', fontSize: 12, lineHeight: 18, marginTop: 2 },
  commentManage: { flexDirection: 'row', gap: 16, marginTop: 7 },
  commentManageText: { color: '#AFC7F5', fontSize: 10, fontWeight: '800' },
  commentInput: { minHeight: 42, maxHeight: 100, borderRadius: 9, borderWidth: 1, borderColor: '#394457', backgroundColor: '#252D3B', padding: 10, color: '#FFFFFF', fontSize: 12, marginTop: 8 },
  sendComment: { alignSelf: 'flex-end', backgroundColor: '#D6E4FF', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, marginTop: 7 },
  sendCommentText: { color: '#10131A', fontSize: 10, fontWeight: '800' },
  mediaPlaceholder: { backgroundColor: '#252E3D', borderRadius: 10, padding: 13, marginTop: 12 },
  mediaText: { color: '#B8C5D8', fontSize: 12 },
  moreHint: { color: '#98A5BA', fontSize: 11, textAlign: 'center', marginTop: 18 },
});
