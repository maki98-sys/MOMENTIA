import { useCallback, useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { LanAuthorizationScope } from '../storage/lan-authenticated-connection';
import { approveMediaDraftSync, listMediaDrafts, type MediaDraft } from '../storage/media-drafts';
import { syncPendingMedia } from '../storage/media-sync';

type Props = { scope: LanAuthorizationScope };

export function LanLocalMedia({ scope }: Props) {
  const [drafts, setDrafts] = useState<MediaDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [approving, setApproving] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const all = await listMediaDrafts();
      setDrafts(all.filter(draft => scope.type === 'ALBUM'
        ? draft.target_album_id === scope.id
        : draft.target_space_id === scope.id));
    } catch {
      setDrafts([]);
    } finally { setLoading(false); }
  }, [scope.type, scope.id]);

  useEffect(() => { void reload(); }, [reload]);
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Text style={styles.title}>Fotografías guardadas en este teléfono ({drafts.length})</Text>
        <Pressable onPress={() => void reload()}><Text style={styles.refresh}>Actualizar</Text></Pressable>
      </View>
      <Text style={styles.description}>Incluye fotografías recibidas por LAN. Permanecen locales hasta que se autorice su sincronización.</Text>
      {!!notice ? <Text style={styles.description}>{notice}</Text> : null}
      {loading ? <Text style={styles.description}>Cargando fotografías…</Text> : drafts.length === 0 ? <Text style={styles.description}>Todavía no hay fotografías locales en este espacio.</Text> : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.list}>
        {drafts.map(draft => <View key={draft.draft_id} style={styles.item}>
          <Image source={{ uri: draft.local_uri }} style={styles.image} resizeMode="cover" />
          <Text style={styles.fileName} numberOfLines={2}>{draft.file_name}</Text>
          <Text style={styles.state}>{draft.sync_state === 'SYNCED' ? 'Sincronizada' : draft.sync_state === 'FAILED' ? 'Requiere revisión' : 'Solo en este teléfono'}</Text>
          {draft.requires_user_approval === 1 ? <Pressable disabled={approving === draft.draft_id} onPress={() => {
            void (async () => {
              setApproving(draft.draft_id);
              try {
                await approveMediaDraftSync(draft.draft_id);
                await syncPendingMedia().catch(() => []);
                setNotice('Autorización guardada. La sincronización continuará cuando haya conexión.');
                await reload();
              } catch (error) {
                setNotice(error instanceof Error ? error.message : 'No se pudo autorizar la sincronización.');
              } finally { setApproving(null); }
            })();
          }} style={styles.approve}><Text style={styles.approveText}>{approving === draft.draft_id ? 'Autorizando…' : 'Autorizar sincronización'}</Text></Pressable> : null}
        </View>)}
      </ScrollView>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 16, padding: 14, marginTop: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', flex: 1 },
  refresh: { color: '#D6E4FF', fontSize: 10, fontWeight: '700' },
  description: { color: '#AAB4C5', fontSize: 10, lineHeight: 15, marginTop: 7 },
  list: { gap: 10, paddingTop: 12, paddingBottom: 2 },
  item: { width: 116 },
  image: { width: 116, height: 116, borderRadius: 10, backgroundColor: '#30394A' },
  fileName: { color: '#E5EAF2', fontSize: 9, lineHeight: 13, marginTop: 6 },
  state: { color: '#AAB4C5', fontSize: 9, marginTop: 4 },
  approve: { backgroundColor: '#D6E4FF', padding: 7, borderRadius: 7, marginTop: 7 },
  approveText: { color: '#10131A', fontSize: 8, fontWeight: '800', textAlign: 'center' },
});
