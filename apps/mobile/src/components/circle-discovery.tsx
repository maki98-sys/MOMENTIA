import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '../api/client';
import { pullServerChanges } from '../storage/sync-pull';

type DiscoverableCircle = {
  id: string;
  name: string;
  description: string | null;
  join_policy: 'approval';
  member_count: number;
  request_status: 'none' | 'pending';
  request_id: string | null;
};

export function CircleDiscovery() {
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [items, setItems] = useState<DiscoverableCircle[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async (term: string) => {
    setLoading(true);
    setError('');
    try {
      const result = await apiRequest<DiscoverableCircle[]>(`/spaces/discover?q=${encodeURIComponent(term)}`);
      setItems(Array.isArray(result) ? result : []);
      setAppliedQuery(term);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudieron buscar círculos.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(''); }, [load]);

  const requestAccess = async (circleId: string) => {
    if (busyId) return;
    setBusyId(circleId);
    setError('');
    setNotice('');
    try {
      await apiRequest(`/spaces/${encodeURIComponent(circleId)}/join-requests`, { method: 'POST' });
      setItems(current => current.map(item => item.id === circleId ? { ...item, request_status: 'pending' } : item));
      setNotice('Solicitud enviada. Te avisaremos cuando los moderadores la revisen.');
      await pullServerChanges();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo enviar la solicitud.');
      await load(appliedQuery);
    } finally {
      setBusyId(null);
    }
  };

  const cancelRequest = async (circleId: string, requestId: string) => {
    if (busyId) return;
    setBusyId(circleId);
    setError('');
    setNotice('');
    try {
      await apiRequest(`/spaces/${encodeURIComponent(circleId)}/join-requests/${encodeURIComponent(requestId)}`, { method: 'DELETE' });
      setItems(current => current.map(item => item.id === circleId
        ? { ...item, request_status: 'none', request_id: null }
        : item));
      setNotice('Solicitud cancelada.');
      await pullServerChanges();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo cancelar la solicitud.');
      await load(appliedQuery);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Descubrir círculos públicos</Text>
      <Text style={styles.description}>Encuentra comunidades públicas que aceptan solicitudes. Los círculos privados y por enlace no aparecen aquí.</Text>
      <View style={styles.searchRow}>
        <TextInput
          accessibilityLabel="Buscar círculos"
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => void load(query.trim())}
          placeholder="Nombre o descripción"
          placeholderTextColor="#8290A5"
          returnKeyType="search"
          maxLength={80}
          style={styles.input}
        />
        <Pressable accessibilityRole="button" disabled={loading} onPress={() => void load(query.trim())} style={styles.searchButton}>
          <Text style={styles.searchText}>Buscar</Text>
        </Pressable>
      </View>
      {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {!!notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {loading ? <ActivityIndicator color="#D6E4FF" style={styles.loader} /> : null}
      {!loading && items.length === 0 ? <Text style={styles.empty}>No encontramos círculos públicos con solicitudes habilitadas.</Text> : null}
      {items.map(item => (
        <View key={item.id} style={styles.circle}>
          <View style={styles.identity}>
            <Text style={styles.name}>{item.name}</Text>
            {item.description ? <Text style={styles.details}>{item.description}</Text> : null}
            <Text style={styles.meta}>{item.member_count} {item.member_count === 1 ? 'miembro' : 'miembros'} · Acceso con aprobación</Text>
          </View>
          {item.request_status === 'pending' ? (
            <Pressable
              accessibilityRole="button"
              disabled={busyId !== null || !item.request_id}
              onPress={() => item.request_id && void cancelRequest(item.id, item.request_id)}
              style={[styles.cancel, busyId === item.id && styles.disabled]}
            >
              <Text style={styles.cancelText}>{busyId === item.id ? 'Procesando…' : 'Cancelar solicitud'}</Text>
            </Pressable>
          ) : (
            <Pressable accessibilityRole="button" disabled={busyId !== null} onPress={() => void requestAccess(item.id)} style={[styles.join, busyId === item.id && styles.disabled]}>
              <Text style={styles.joinText}>{busyId === item.id ? 'Enviando…' : 'Solicitar acceso'}</Text>
            </Pressable>
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 18, padding: 14, borderWidth: 1, borderColor: '#30394A', borderRadius: 16, backgroundColor: '#1A202C' },
  title: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  description: { color: '#AAB4C5', fontSize: 11, lineHeight: 17, marginTop: 6 },
  searchRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  input: { flex: 1, minWidth: 0, color: '#FFFFFF', backgroundColor: '#10131A', borderWidth: 1, borderColor: '#3A465A', borderRadius: 9, paddingHorizontal: 10, paddingVertical: 9, fontSize: 12 },
  searchButton: { justifyContent: 'center', paddingHorizontal: 12, borderRadius: 9, backgroundColor: '#D6E4FF' },
  searchText: { color: '#10131A', fontSize: 11, fontWeight: '800' },
  error: { color: '#F0A09A', fontSize: 11, lineHeight: 17, marginTop: 8 },
  notice: { color: '#9ED9B2', fontSize: 11, lineHeight: 17, marginTop: 8 },
  loader: { marginTop: 12 },
  empty: { color: '#98A5BA', fontSize: 11, lineHeight: 17, marginTop: 12 },
  circle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: '#30394A' },
  identity: { flex: 1 },
  name: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  details: { color: '#C1CAD8', fontSize: 11, lineHeight: 16, marginTop: 4 },
  meta: { color: '#98A5BA', fontSize: 10, marginTop: 5 },
  join: { paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8, backgroundColor: '#D6E4FF' },
  joinText: { color: '#10131A', fontSize: 10, fontWeight: '800' },
  cancel: { paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8, backgroundColor: '#30394A' },
  cancelText: { color: '#F0C987', fontSize: 10, fontWeight: '800' },
  disabled: { opacity: 0.55 },
});
