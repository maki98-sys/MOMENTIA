import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '../../src/api/client';
import { refreshAuthorizedSnapshot } from '../../src/storage/sync-pull';

export default function CoupleInviteScreen() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const accept = async () => {
    if (busy) return;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      setError('El enlace de invitación no es válido.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest('/couple-invitations/accept', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      try { await refreshAuthorizedSnapshot(); } catch { /* membership is already committed */ }
      Alert.alert('Espacio creado', 'La experiencia privada en pareja ya está disponible en Eventos.', [
        { text: 'Continuar', onPress: () => router.replace('/(tabs)/events') },
      ]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo aceptar la invitación.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.screen}>
      <Text style={styles.eyebrow}>MOMENTIA / EN PAREJA</Text>
      <Text style={styles.title}>Una experiencia para dos</Text>
      <Text style={styles.description}>Al aceptar, se creará un espacio privado compartido entre tu cuenta y la persona que te invitó.</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable disabled={busy} onPress={() => void accept()} style={[styles.button, busy && styles.disabled]}>
        {busy ? <ActivityIndicator color="#10131A" /> : <Text style={styles.buttonText}>Aceptar invitación</Text>}
      </Pressable>
      <Pressable disabled={busy} onPress={() => router.back()} style={styles.back}><Text style={styles.backText}>Ahora no</Text></Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#10131A', justifyContent: 'center', padding: 24 },
  eyebrow: { color: '#98A5BA', fontSize: 10, letterSpacing: 2, fontWeight: '700' },
  title: { color: '#FFFFFF', fontSize: 28, fontWeight: '800', marginTop: 12 },
  description: { color: '#AAB4C5', fontSize: 14, lineHeight: 21, marginTop: 10 },
  error: { color: '#F0A3A3', fontSize: 12, marginTop: 18 },
  button: { backgroundColor: '#D6E4FF', borderRadius: 13, padding: 16, alignItems: 'center', marginTop: 26 },
  buttonText: { color: '#10131A', fontWeight: '800' },
  disabled: { opacity: 0.7 },
  back: { alignItems: 'center', padding: 14, marginTop: 8 },
  backText: { color: '#AAB4C5', fontWeight: '700' },
});
