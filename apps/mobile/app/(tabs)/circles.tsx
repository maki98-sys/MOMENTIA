import { Link } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CachedSpacesScreen } from '../../src/components/cached-spaces-screen';

export default function CirclesScreen() {
  return (
    <View style={styles.container}>
      <CachedSpacesScreen
        type="CIRCLE"
        eyebrow="MOMENTIA / CÍRCULOS"
        title="Tu gente, en privado"
        description="Crea espacios para familia y amistades con álbumes y permisos por miembro."
        icon="◎"
        emptyTitle="Todavía no tienes círculos"
        emptyDescription="Los círculos en los que tengas membresía activa aparecerán aquí, incluso cuando no haya conexión."
      />
      <Link href={{ pathname: '/space-create', params: { type: 'CIRCLE' } }} asChild>
        <Pressable style={styles.create}><Text style={styles.createText}>＋ Crear círculo</Text></Pressable>
      </Link>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  create: { position: 'absolute', bottom: 16, alignSelf: 'center', backgroundColor: '#D6E4FF', borderRadius: 13, paddingVertical: 14, paddingHorizontal: 22 },
  createText: { color: '#10131A', fontWeight: '800' },
});
