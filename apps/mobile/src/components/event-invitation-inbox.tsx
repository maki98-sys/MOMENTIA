import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { apiRequest } from '../api/client';
import { pullServerChanges } from '../storage/sync-pull';

type Invitation = {
  id: string;
  space_id: string;
  event_name: string;
  inviter_name: string | null;
  expires_at: string;
  created_at: string;
};

function formatExpiry(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Vigencia no disponible';
  return `Vence ${date.toLocaleString('es-EC', {
    dateStyle: 'medium',
    timeStyle: 'short',
  })}`;
}

export function EventInvitationInbox({ onAccepted }: { onAccepted?: () => void }) {
  const [items, setItems] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await apiRequest<Invitation[]>('/event-invitations/inbox');
      setItems(Array.isArray(result) ? result : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudieron cargar las invitaciones.');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const respond = async (invitation: Invitation, decision: 'accept' | 'reject') => {
    if (busyId) return;
    setBusyId(invitation.id);
    setError('');
    try {
      await apiRequest(`/event-invitations/${encodeURIComponent(invitation.id)}/respond`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setItems(current => current.filter(item => item.id !== invitation.id));
      if (decision === 'accept') {
        // Refresh the authorized local snapshot so the accepted event appears in its tab.
        try {
          await pullServerChanges();
        } catch {
          // The accepted membership is already committed; the parent will retry refreshing its snapshot.
        }
        onAccepted?.();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo responder la invitación.');
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const confirmReject = (invitation: Invitation) => {
    Alert.alert(
      'Rechazar invitación',
      `¿Quieres rechazar la invitación a «${invitation.event_name}»? Esta acción no se puede deshacer.`,
      [
        { text: 'Volver', style: 'cancel' },
        { text: 'Rechazar', style: 'destructive', onPress: () => void respond(invitation, 'reject') },
      ],
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.heading}>
        <Text style={styles.title}>Invitaciones recibidas</Text>
        <Pressable accessibilityRole="button" onPress={() => { setLoading(true); void load(); }} style={styles.refresh}>
          <Text style={styles.refreshText}>Actualizar</Text>
        </Pressable>
      </View>
      {loading ? <ActivityIndicator color="#D6E4FF" style={styles.loader} /> : null}
      {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {!loading && items.length === 0 ? <Text style={styles.empty}>No tienes invitaciones pendientes.</Text> : null}
      {items.map(invitation => (
        <View key={invitation.id} style={styles.card}>
          <Text style={styles.eventName}>{invitation.event_name}</Text>
          <Text style={styles.meta}>Invitación de {invitation.inviter_name || 'un miembro de Momentia'}</Text>
          <Text style={styles.expiry}>{formatExpiry(invitation.expires_at)}</Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              disabled={busyId !== null}
              onPress={() => confirmReject(invitation)}
              style={[styles.reject, busyId !== null && styles.disabled]}
            >
              <Text style={styles.rejectText}>Rechazar</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busyId !== null}
              onPress={() => void respond(invitation, 'accept')}
              style={[styles.accept, busyId !== null && styles.disabled]}
            >
              <Text style={styles.acceptText}>{busyId === invitation.id ? 'Guardando…' : 'Aceptar'}</Text>
            </Pressable>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginHorizontal: 22, marginTop: 12, marginBottom: 84, padding: 14, borderRadius: 16, borderWidth: 1, borderColor: '#30394A', backgroundColor: '#1A202C' },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', flex: 1 },
  refresh: { paddingVertical: 7, paddingHorizontal: 10, borderRadius: 8, backgroundColor: '#30394A' },
  refreshText: { color: '#D6E4FF', fontSize: 10, fontWeight: '800' },
  loader: { marginTop: 14 },
  error: { color: '#F0A09A', fontSize: 11, lineHeight: 17, marginTop: 10 },
  empty: { color: '#98A5BA', fontSize: 11, marginTop: 12 },
  card: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#30394A' },
  eventName: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  meta: { color: '#98A5BA', fontSize: 11, marginTop: 4 },
  expiry: { color: '#D6E4FF', fontSize: 10, marginTop: 5 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 10 },
  reject: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: '#30394A' },
  rejectText: { color: '#D6E4FF', fontSize: 11, fontWeight: '800' },
  accept: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: '#D6E4FF' },
  acceptText: { color: '#10131A', fontSize: 11, fontWeight: '800' },
  disabled: { opacity: 0.55 },
});
