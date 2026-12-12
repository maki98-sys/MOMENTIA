import { useState } from 'react';
import { Link } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CachedSpacesScreen } from '../../src/components/cached-spaces-screen';
import { EventInvitationInbox } from '../../src/components/event-invitation-inbox';

export default function EventsScreen() {
  const [refreshKey, setRefreshKey] = useState(0);
  return (
    <View style={styles.container}>
      <CachedSpacesScreen
        refreshKey={refreshKey}
        type="EVENT"
        eyebrow="MOMENTIA / EVENTOS"
        title="Recuerdos compartidos"
        description="Reúne las fotos de cumpleaños, viajes, bodas y encuentros en un álbum colaborativo."
        icon="▧"
        emptyTitle="Todavía no tienes eventos"
        emptyDescription="Cuando formes parte de un evento, aparecerá aquí. La lista utiliza tu copia autorizada y se puede actualizar al recuperar conexión."
      />
      <EventInvitationInbox onAccepted={() => setRefreshKey(current => current + 1)} />
      <Link href="/event-invite/scan" asChild>
        <Pressable style={styles.scan}><Text style={styles.scanText}>▦  Escanear invitación QR</Text></Pressable>
      </Link>
      <Link href={{ pathname: '/space-create', params: { type: 'EVENT' } }} asChild>
        <Pressable style={styles.create}><Text style={styles.createText}>＋ Crear evento</Text></Pressable>
      </Link>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  create: { position: 'absolute', bottom: 16, alignSelf: 'center', backgroundColor: '#D6E4FF', borderRadius: 13, paddingVertical: 14, paddingHorizontal: 22 },
  scan: { position: 'absolute', bottom: 78, alignSelf: 'center', backgroundColor: '#30394A', borderRadius: 13, paddingVertical: 12, paddingHorizontal: 18 },
  scanText: { color: '#D6E4FF', fontWeight: '800', fontSize: 12 },
  createText: { color: '#10131A', fontWeight: '800' },
});
