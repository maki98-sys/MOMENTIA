import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { apiRequest } from '../api/client';
import { env } from '../config/env';

type InviteLink = {
  id: string;
  role: 'member' | 'guest';
  expires_at: string;
  max_uses: number;
  uses: number;
  created_at: string;
};
type CreatedLink = InviteLink & { token: string };

export function EventInviteLinkManager({ spaceId }: { spaceId: string }) {
  const [links, setLinks] = useState<InviteLink[]>([]);
  const [created, setCreated] = useState<CreatedLink | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await apiRequest<InviteLink[]>(`/spaces/${encodeURIComponent(spaceId)}/event/invite-links`);
      setLinks(Array.isArray(result) ? result : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudieron cargar los enlaces.');
    } finally {
      setLoading(false);
    }
  }, [spaceId]);

  useEffect(() => { void load(); }, [load]);

  const createLink = async (role: 'member' | 'guest') => {
    if (creating) return;
    setCreating(true);
    setError('');
    setCreated(null);
    try {
      const result = await apiRequest<CreatedLink>(`/spaces/${encodeURIComponent(spaceId)}/event/invite-links`, {
        method: 'POST',
        body: JSON.stringify({ expiresInHours: 168, maxUses: 50, role }),
      });
      setCreated(result);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo crear el enlace.');
    } finally {
      setCreating(false);
    }
  };

  const confirmRevoke = (link: InviteLink) => {
    Alert.alert(
      'Revocar enlace',
      'Las personas que aún no lo hayan usado ya no podrán unirse con este enlace. Esta acción no se puede deshacer.',
      [
        { text: 'Conservar enlace', style: 'cancel' },
        { text: 'Revocar', style: 'destructive', onPress: () => void revoke(link.id) },
      ],
    );
  };

  const revoke = async (id: string) => {
    if (revokingId) return;
    setRevokingId(id);
    setError('');
    try {
      await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/event/invite-links/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setLinks(current => current.filter(link => link.id !== id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo revocar el enlace.');
    } finally {
      setRevokingId(null);
    }
  };

  const deepLink = created ? (env.guestWebUrl ? new URL('/event-invite/' + created.token, env.guestWebUrl).toString() : 'momentia://event-invite/' + created.token) : '';

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Enlaces de invitación</Text>
      <Text style={styles.description}>Crea enlaces temporales para que otras personas se unan al evento. Cada enlace admite hasta 50 usos y vence en 7 días.</Text>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" disabled={creating} onPress={() => void createLink('member')} style={[styles.primary, creating && styles.disabled]}>
          <Text style={styles.primaryText}>{creating ? 'Creando…' : '＋ Enlace de miembro'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={creating} onPress={() => void createLink('guest')} style={[styles.secondary, creating && styles.disabled]}>
          <Text style={styles.secondaryText}>Enlace de invitado</Text>
        </Pressable>
      </View>
      {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {created ? (
        <View style={styles.created}>
          <Text style={styles.createdTitle}>Invitación lista para compartir</Text>
          <View style={styles.qrFrame} accessibilityLabel="Código QR de invitación al evento">
            <QRCode value={deepLink} size={196} color="#10131A" backgroundColor="#FFFFFF" ecl="H" />
          </View>
          <Text style={styles.hint}>Escanea este código desde la cámara de Momentia o comparte el enlace directo.</Text>
          <Text selectable style={styles.token}>{deepLink}</Text>
          <Pressable accessibilityRole="button" onPress={() => void Share.share({ message: `Únete a mi evento en Momentia: ${deepLink}` })} style={styles.share}>
            <Text style={styles.shareText}>Compartir invitación</Text>
          </Pressable>
          <Text style={styles.hint}>El código es de un solo uso para mostrarlo: el servidor no permite recuperarlo después de salir de esta pantalla. Genera otro si lo pierdes.</Text>
          <Pressable accessibilityRole="button" onPress={() => setCreated(null)} style={styles.dismiss}><Text style={styles.dismissText}>Ocultar código</Text></Pressable>
        </View>
      ) : null}
      <View style={styles.listHeader}>
        <Text style={styles.listTitle}>Enlaces activos</Text>
        <Pressable accessibilityRole="button" onPress={() => void load()}><Text style={styles.refresh}>Actualizar</Text></Pressable>
      </View>
      {loading ? <ActivityIndicator color="#D6E4FF" style={styles.loader} /> : null}
      {!loading && links.length === 0 ? <Text style={styles.empty}>No hay enlaces activos.</Text> : null}
      {links.map(link => (
        <View key={link.id} style={styles.linkRow}>
          <View style={styles.linkInfo}>
            <Text style={styles.linkRole}>{link.role === 'guest' ? 'Invitado' : 'Miembro'}</Text>
            <Text style={styles.meta}>{link.uses}/{link.max_uses} usos · vence {new Date(link.expires_at).toLocaleDateString()}</Text>
          </View>
          <Pressable accessibilityRole="button" disabled={revokingId !== null} onPress={() => confirmRevoke(link)} style={[styles.revoke, revokingId !== null && styles.disabled]}>
            <Text style={styles.revokeText}>{revokingId === link.id ? '…' : 'Revocar'}</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 18, padding: 14, borderWidth: 1, borderColor: '#30394A', borderRadius: 16, backgroundColor: '#1A202C' },
  title: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  description: { color: '#AAB4C5', fontSize: 11, lineHeight: 17, marginTop: 6 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  primary: { paddingVertical: 9, paddingHorizontal: 11, borderRadius: 9, backgroundColor: '#D6E4FF' },
  primaryText: { color: '#10131A', fontSize: 10, fontWeight: '800' },
  secondary: { paddingVertical: 9, paddingHorizontal: 11, borderRadius: 9, backgroundColor: '#30394A' },
  secondaryText: { color: '#D6E4FF', fontSize: 10, fontWeight: '800' },
  disabled: { opacity: 0.55 },
  error: { color: '#F0A09A', fontSize: 11, lineHeight: 17, marginTop: 10 },
  created: { marginTop: 12, padding: 12, borderRadius: 10, backgroundColor: '#252E3D', gap: 9, alignItems: 'flex-start' },
  createdTitle: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  qrFrame: { alignSelf: 'center', padding: 12, borderRadius: 10, backgroundColor: '#FFFFFF', marginVertical: 4 },
  token: { color: '#D6E4FF', fontSize: 11, lineHeight: 18 },
  hint: { color: '#AAB4C5', fontSize: 10, lineHeight: 15 },
  share: { alignSelf: 'flex-start', paddingVertical: 8, paddingHorizontal: 11, borderRadius: 8, backgroundColor: '#D6E4FF' },
  shareText: { color: '#10131A', fontSize: 10, fontWeight: '800' },
  dismiss: { alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 9, borderRadius: 7, backgroundColor: '#30394A' },
  dismissText: { color: '#D6E4FF', fontSize: 10, fontWeight: '700' },
  listHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 },
  listTitle: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  refresh: { color: '#D6E4FF', fontSize: 10, fontWeight: '800' },
  loader: { marginTop: 12 },
  empty: { color: '#98A5BA', fontSize: 10, marginTop: 10 },
  linkRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#30394A' },
  linkInfo: { flex: 1 },
  linkRole: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  meta: { color: '#98A5BA', fontSize: 10, marginTop: 4 },
  revoke: { paddingVertical: 7, paddingHorizontal: 9, borderRadius: 8, backgroundColor: '#30394A' },
  revokeText: { color: '#F0A09A', fontSize: 10, fontWeight: '800' },
});
