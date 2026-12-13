import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '../api/client';
import { refreshAuthorizedSnapshot } from '../storage/sync-pull';

type Invitation = {
  id: string;
  inviter_id: string;
  inviter_name: string | null;
  space_name: string;
  expires_at: string;
  created_at: string;
};

type Props = { onChanged?: () => void };

export function CoupleInvitationInbox({ onChanged }: Props) {
  const [items, setItems] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setError('');
    try {
      const result = await apiRequest<Invitation[]>('/spaces/couple-invitations/inbox');
      setItems(Array.isArray(result) ? result : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudieron consultar las invitaciones en pareja.');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  const respond = async (item: Invitation, decision: 'accept' | 'reject') => {
    if (busyId) return;
    setBusyId(item.id);
    setError('');
    try {
      await apiRequest(`/spaces/couple-invitations/${encodeURIComponent(item.id)}/respond`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setItems(current => current.filter(candidate => candidate.id !== item.id));
      if (decision === 'accept') {
        try { await refreshAuthorizedSnapshot(); } catch { /* accepted membership is committed; refresh can retry */ }
        Alert.alert('Invitación aceptada', 'El espacio privado ya está disponible en Eventos.');
      }
      onChanged?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo responder la invitación.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Invitaciones en pareja</Text>
        <Pressable accessibilityRole="button" onPress={() => void refresh()}><Text style={styles.refresh}>Actualizar</Text></Pressable>
      </View>
      {loading ? <ActivityIndicator color="#D6E4FF" /> : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {!loading && items.length === 0 ? <Text style={styles.empty}>No tienes invitaciones pendientes.</Text> : null}
      {items.map(item => (
        <View key={item.id} style={styles.card}>
          <Text style={styles.spaceName}>{item.space_name}</Text>
          <Text style={styles.description}>Invitación de {item.inviter_name || 'otra persona'} para compartir un espacio privado.</Text>
          <Text style={styles.expiry}>Vence: {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(item.expires_at))}</Text>
          <View style={styles.actions}>
            <Pressable disabled={busyId !== null} onPress={() => void respond(item, 'accept')} style={styles.accept}>
              <Text style={styles.acceptText}>{busyId === item.id ? 'Procesando…' : 'Aceptar'}</Text>
            </Pressable>
            <Pressable disabled={busyId !== null} onPress={() => Alert.alert('Rechazar invitación', '¿Quieres rechazar esta invitación?', [
              { text: 'Cancelar', style: 'cancel' },
              { text: 'Rechazar', style: 'destructive', onPress: () => void respond(item, 'reject') },
            ])} style={styles.reject}>
              <Text style={styles.rejectText}>Rechazar</Text>
            </Pressable>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginHorizontal: 14, marginTop: 12, marginBottom: 10, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: '#30394A', backgroundColor: '#1A202C' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  title: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  refresh: { color: '#D6E4FF', fontSize: 11, fontWeight: '700' },
  empty: { color: '#AAB4C5', fontSize: 11, lineHeight: 17 },
  error: { color: '#F0A09A', fontSize: 11, lineHeight: 17, marginBottom: 8 },
  card: { borderTopWidth: 1, borderTopColor: '#30394A', paddingTop: 12, marginTop: 8 },
  spaceName: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  description: { color: '#AAB4C5', fontSize: 11, lineHeight: 16, marginTop: 4 },
  expiry: { color: '#8290A5', fontSize: 10, marginTop: 5 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  accept: { backgroundColor: '#D6E4FF', borderRadius: 9, paddingHorizontal: 14, paddingVertical: 9 },
  acceptText: { color: '#10131A', fontSize: 10, fontWeight: '800' },
  reject: { borderWidth: 1, borderColor: '#596579', borderRadius: 9, paddingHorizontal: 14, paddingVertical: 9 },
  rejectText: { color: '#D2D9E5', fontSize: 10, fontWeight: '700' },
});
