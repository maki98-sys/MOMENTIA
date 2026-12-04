import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { apiRequest } from '../src/api/client';
import { signOut } from '../src/auth/firebase-auth';
import { colors, radius, spacing, typography } from '../src/theme/tokens';

type Visibility = 'public' | 'followers' | 'private';
type Account = { id: string; email: string | null; profile: { displayName: string; bio: string | null; visibility: Visibility } | null };
const options: Array<{ value: Visibility; label: string; help: string }> = [
  { value: 'public', label: 'Público', help: 'Cualquier persona puede ver tu perfil.' },
  { value: 'followers', label: 'Seguidores', help: 'Personas que te siguen.' },
  { value: 'private', label: 'Privado', help: 'Solo tú puedes ver tu perfil.' },
];

export default function ProfileScreen() {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [bio, setBio] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('public');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void apiRequest<Account>('/me').then(account => {
      if (!active) return;
      setEmail(account.email ?? '');
      setName(account.profile?.displayName ?? '');
      setBio(account.profile?.bio ?? '');
      setVisibility(account.profile?.visibility ?? 'public');
    }).catch(reason => {
      if (active) setError(reason instanceof Error ? reason.message : 'No se pudo cargar tu cuenta.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const save = async () => {
    const displayName = name.trim();
    if (!displayName || displayName.length > 80 || bio.length > 500) {
      Alert.alert('Revisa tus datos', 'El nombre debe tener entre 1 y 80 caracteres y la biografía hasta 500.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/me/profile', { method: 'PATCH', body: JSON.stringify({ displayName, bio: bio.trim() || null, visibility }) });
      Alert.alert('Perfil actualizado', 'Tus cambios ya están guardados en MOMENTIA.');
    } catch (reason) {
      Alert.alert('No se pudo guardar', reason instanceof Error ? reason.message : 'Inténtalo de nuevo.');
    } finally { setSaving(false); }
  };

  const logout = () => Alert.alert('Cerrar sesión', '¿Quieres salir de tu cuenta?', [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Cerrar sesión', style: 'destructive', onPress: () => {
      void signOut().then(() => router.replace('/sign-in')).catch(reason => {
        Alert.alert('No se pudo cerrar sesión', reason instanceof Error ? reason.message : 'Inténtalo de nuevo.');
      });
    } },
  ]);

  return (
    <ScrollView style={styles.safe} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Pressable onPress={() => router.back()} style={styles.back}><Text style={styles.backText}>‹  Volver</Text></Pressable>
      <Text style={styles.eyebrow}>TU CUENTA</Text>
      <Text style={styles.title}>Mi perfil</Text>
      <Text style={styles.subtitle}>Edita tu información y controla quién puede verla.</Text>
      {loading ? <ActivityIndicator color={colors.accent} style={styles.loader} /> : null}
      {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {!loading && !error ? <>
        <View style={styles.account}>
          <Text style={styles.label}>CORREO DE LA CUENTA</Text>
          <Text style={styles.email}>{email || 'No disponible'}</Text>
        </View>
        <Text style={styles.label}>NOMBRE PARA MOSTRAR</Text>
        <TextInput value={name} onChangeText={setName} maxLength={80} editable={!saving} placeholder="¿Cómo te llamas?" placeholderTextColor={colors.textSubtle} style={styles.input} />
        <Text style={styles.counter}>{name.length}/80</Text>
        <Text style={[styles.label, styles.bioLabel]}>BIOGRAFÍA</Text>
        <TextInput value={bio} onChangeText={setBio} maxLength={500} multiline textAlignVertical="top" editable={!saving} placeholder="Algo breve sobre ti..." placeholderTextColor={colors.textSubtle} style={[styles.input, styles.bio]} />
        <Text style={styles.counter}>{bio.length}/500</Text>
        <Text style={styles.sectionTitle}>Privacidad del perfil</Text>
        <View style={styles.options}>
          {options.map(option => {
            const selected = visibility === option.value;
            return <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ checked: selected }} onPress={() => setVisibility(option.value)} style={[styles.option, selected && styles.selected]}>
              <View style={styles.radio}>{selected ? <View style={styles.dot} /> : null}</View>
              <View style={styles.optionCopy}><Text style={styles.optionTitle}>{option.label}</Text><Text style={styles.help}>{option.help}</Text></View>
            </Pressable>;
          })}
        </View>
        <Pressable disabled={saving} onPress={() => void save()} style={[styles.save, saving && styles.disabled]}>
          {saving ? <ActivityIndicator color={colors.accentText} /> : <Text style={styles.saveText}>Guardar cambios</Text>}
        </Pressable>
      </> : null}
      <Pressable onPress={logout} style={styles.logout}><Text style={styles.logoutText}>Cerrar sesión</Text></Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { flexGrow: 1, padding: 22, paddingTop: 30, paddingBottom: 38 },
  back: { paddingVertical: 8, marginBottom: 28 },
  backText: { color: colors.accent, fontSize: 13, fontWeight: '700' },
  eyebrow: { ...typography.eyebrow, color: colors.textMuted },
  title: { ...typography.screenTitle, color: colors.text, marginTop: 10 },
  subtitle: { ...typography.body, color: colors.textSecondary, marginTop: 8 },
  loader: { marginTop: 36 },
  error: { color: colors.danger, marginTop: 20 },
  account: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, padding: spacing.lg, marginTop: 25, marginBottom: 22 },
  label: { color: colors.textMuted, fontSize: 10, fontWeight: '800', letterSpacing: 1.4, marginBottom: 9 },
  email: { color: colors.text, fontSize: 14 },
  input: { minHeight: 52, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 14, color: colors.text, backgroundColor: colors.surface, fontSize: 14 },
  bioLabel: { marginTop: 20 },
  bio: { minHeight: 110, paddingTop: 13 },
  counter: { color: colors.textSubtle, fontSize: 10, textAlign: 'right', marginTop: 5 },
  sectionTitle: { color: colors.text, fontSize: 16, fontWeight: '800', marginTop: 28, marginBottom: 12 },
  options: { gap: 9 },
  option: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, padding: 14 },
  selected: { borderColor: colors.accent, backgroundColor: colors.surfaceElevated },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: colors.textMuted, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.accent },
  optionCopy: { marginLeft: 12, flex: 1 },
  optionTitle: { color: colors.text, fontSize: 13, fontWeight: '700' },
  help: { color: colors.textMuted, fontSize: 11, marginTop: 3 },
  save: { minHeight: 54, borderRadius: radius.md, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', marginTop: 26 },
  saveText: { color: colors.accentText, fontSize: 14, fontWeight: '800' },
  disabled: { opacity: 0.7 },
  logout: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 24, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  logoutText: { color: colors.danger, fontSize: 13, fontWeight: '800' },
});
