import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '../api/client';
import { pullServerChanges } from '../storage/sync-pull';

type JoinRequest = {
  id: string;
  requester_id: string;
  display_name: string | null;
  status: 'pending';
  created_at: string;
};

type Props = { spaceId: string };

export function CircleJoinRequestReview({ spaceId }: Props) {
  const [items, setItems] = useState<JoinRequest[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await apiRequest<JoinRequest[]>(`/spaces/${encodeURIComponent(spaceId)}/join-requests`);
      setItems(Array.isArray(result) ? result : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudieron cargar las solicitudes.');
    } finally {
      setLoading(false);
    }
  }, [spaceId]);

  useEffect(() => {
    if (expanded) void load();
  }, [expanded, load]);

  const respond = async (requestId: string, decision: 'approve' | 'reject') => {
    if (busyId) return;
    setBusyId(requestId);
    setError('');
    try {
      await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/join-requests/${encodeURIComponent(requestId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ decision }),
      });
      setItems(current => current.filter(item => item.id !== requestId));
      if (decision === 'approve') await pullServerChanges();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo resolver la solicitud.');
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const confirmReject = (requestId: string, displayName: string | null) => {
    Alert.alert(
      'Rechazar solicitud',
      `¿Quieres rechazar la solicitud de ${displayName || 'este usuario'}? Esta acción no se puede deshacer.`,
      [
        { text: 'Volver', style: 'cancel' },
        { text: 'Rechazar', style: 'destructive', onPress: () => void respond(requestId, 'reject') },
      ],
    );
  };

  return (
    <View style={styles.container}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)} style={styles.toggle}>
        <Text style={styles.toggleText}>{expanded ? 'Ocultar solicitudes' : 'Revisar solicitudes de acceso'}</Text>
        <Text style={styles.chevron}>{expanded ? '−' : '+'}</Text>
      </Pressable>
      {expanded ? (
        <View style={styles.content}>
          <Pressable accessibilityRole="button" onPress={() => void load()} style={styles.refresh}>
            <Text style={styles.refreshText}>Actualizar lista</Text>
          </Pressable>
          {loading ? <ActivityIndicator color="#D6E4FF" style={styles.loader} /> : null}
          {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
          {!loading && items.length === 0 ? <Text style={styles.empty}>No hay solicitudes pendientes.</Text> : null}
          {items.map(item => (
            <View key={item.id} style={styles.request}>
              <View style={styles.identity}>
                <Text style={styles.name}>{item.display_name || 'Usuario de Momentia'}</Text>
                <Text style={styles.meta}>Solicitud pendiente</Text>
              </View>
              <View style={styles.actions}>
                <Pressable accessibilityRole="button" disabled={busyId !== null} onPress={() => confirmReject(item.id, item.display_name)} style={[styles.reject, busyId !== null && styles.disabled]}>
                  <Text style={styles.rejectText}>Rechazar</Text>
                </Pressable>
                <Pressable accessibilityRole="button" disabled={busyId !== null} onPress={() => void respond(item.id, 'approve')} style={[styles.approve, busyId !== null && styles.disabled]}>
                  <Text style={styles.approveText}>{busyId === item.id ? '…' : 'Aprobar'}</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 12, borderTopWidth: 1, borderTopColor: '#30394A', paddingTop: 10 },
  toggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 36 },
  toggleText: { color: '#D6E4FF', fontSize: 11, fontWeight: '800' },
  chevron: { color: '#D6E4FF', fontSize: 18, fontWeight: '700' },
  content: { marginTop: 8 },
  refresh: { alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 9, borderRadius: 8, backgroundColor: '#30394A' },
  refreshText: { color: '#D6E4FF', fontSize: 10, fontWeight: '700' },
  loader: { marginTop: 12 },
  error: { color: '#F0A09A', fontSize: 11, lineHeight: 17, marginTop: 8 },
  empty: { color: '#98A5BA', fontSize: 11, marginTop: 10 },
  request: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#30394A' },
  identity: { flex: 1 },
  name: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  meta: { color: '#98A5BA', fontSize: 10, marginTop: 3 },
  actions: { flexDirection: 'row', gap: 6 },
  reject: { paddingVertical: 7, paddingHorizontal: 9, borderRadius: 8, backgroundColor: '#30394A' },
  rejectText: { color: '#D6E4FF', fontSize: 10, fontWeight: '800' },
  approve: { paddingVertical: 7, paddingHorizontal: 9, borderRadius: 8, backgroundColor: '#D6E4FF' },
  approveText: { color: '#10131A', fontSize: 10, fontWeight: '800' },
  disabled: { opacity: 0.55 },
});
