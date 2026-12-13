import { useState } from 'react';
import { Link } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CachedSpacesScreen } from '../../src/components/cached-spaces-screen';
import { EventInvitationInbox } from '../../src/components/event-invitation-inbox';\nimport { CoupleInvitationInbox } from '../../src/components/couple-invitation-inbox';

const creationTypes = [
  { type: 'EVENT', title: 'Evento social', description: 'Cumpleaños, fiestas, viajes, bodas y reuniones.', symbol: '✦' },
  { type: 'COUPLE', title: 'Evento en pareja', description: 'Un diario privado de recuerdos para dos personas.', symbol: '♡' },
  { type: 'CIRCLE', title: 'Círculo privado', description: 'Un espacio exclusivo para familia y amistades.', symbol: '◉' },
] as const;

export default function EventsScreen() {
  const [refreshKey, setRefreshKey] = useState(0);
  return (
    <View style={styles.container}>
      <Link href="/profile" asChild><Pressable accessibilityRole="button" accessibilityLabel="Abrir mi cuenta" style={styles.profile}><Text style={styles.profileText}>●</Text></Pressable></Link>
      <CachedSpacesScreen
        refreshKey={refreshKey}
        type="ALL"
        eyebrow="MOMENTIA / EVENTOS"
        title="Tus espacios y recuerdos"
        description="Crea eventos sociales, comparte un diario en pareja o reúne a tu gente en un círculo privado."
        icon="▧"
        emptyTitle="Todavía no tienes espacios"
        emptyDescription="Crea tu primer evento, invita a las personas y reúne los recuerdos en un álbum compartido."
      />
      <EventInvitationInbox onAccepted={() => setRefreshKey(current => current + 1)} />\n      <CoupleInvitationInbox onChanged={() => setRefreshKey(current => current + 1)} />
      <Link href="/event-invite/scan" asChild>
        <Pressable style={styles.scan}><Text style={styles.scanText}>▦  Escanear invitación QR</Text></Pressable>
      </Link>
      <View style={styles.createPanel}>
        <Text style={styles.createHeading}>Crear una experiencia</Text>
        <View style={styles.createOptions}>
          {creationTypes.map(item => (
            <Link key={item.type} href={{ pathname: '/space-create', params: { type: item.type } }} asChild>
              <Pressable style={styles.createOption}>
                <Text style={styles.symbol}>{item.symbol}</Text>
                <Text style={styles.optionTitle}>{item.title}</Text>
                <Text style={styles.optionDescription}>{item.description}</Text>
              </Pressable>
            </Link>
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  profile: { position: 'absolute', top: 18, right: 18, zIndex: 5, width: 34, height: 34, borderRadius: 17, backgroundColor: '#30394A', alignItems: 'center', justifyContent: 'center' },
  profileText: { color: '#D6E4FF', fontSize: 15, fontWeight: '800' },
  createPanel: { position: 'absolute', bottom: 12, left: 14, right: 14, backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 18, padding: 12 },
  createHeading: { color: '#FFFFFF', fontWeight: '800', fontSize: 12, marginBottom: 9 },
  createOptions: { flexDirection: 'row', gap: 7 },
  createOption: { flex: 1, minHeight: 100, borderRadius: 12, backgroundColor: '#30394A', padding: 9 },
  symbol: { color: '#D6E4FF', fontSize: 17, marginBottom: 5 },
  optionTitle: { color: '#FFFFFF', fontWeight: '800', fontSize: 10 },
  optionDescription: { color: '#B8C5D8', fontSize: 9, lineHeight: 13, marginTop: 4 },
  scan: { position: 'absolute', bottom: 150, alignSelf: 'center', backgroundColor: '#30394A', borderRadius: 13, paddingVertical: 10, paddingHorizontal: 16 },
  scanText: { color: '#D6E4FF', fontWeight: '800', fontSize: 11 },
});
