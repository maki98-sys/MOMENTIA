import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Link } from 'expo-router';
import { colors, radius, spacing, typography } from '../theme/tokens';

type AuthScreenProps = {
  mode: 'sign-in' | 'sign-up' | 'reset';
  onSubmit: (email: string, password: string) => Promise<void>;
};

const copy = {
  'sign-in': {
    eyebrow: 'QUÉ BUENO TENERTE DE VUELTA',
    title: 'Entra a tus momentos',
    subtitle: 'Inicia sesión para volver a conectar con tus recuerdos.',
    action: 'Iniciar sesión',
    footer: '¿Aún no tienes cuenta?',
    footerLink: 'Crear cuenta',
  },
  'sign-up': {
    eyebrow: 'TU HISTORIA COMIENZA AQUÍ',
    title: 'Crea tu cuenta',
    subtitle: 'Un espacio para guardar y compartir lo que importa.',
    action: 'Crear cuenta',
    footer: '¿Ya tienes una cuenta?',
    footerLink: 'Iniciar sesión',
  },
  reset: {
    eyebrow: 'RECUPERA EL ACCESO',
    title: 'Restablece tu contraseña',
    subtitle: 'Te enviaremos un enlace para crear una contraseña nueva.',
    action: 'Enviar enlace',
    footer: '¿Recordaste tu contraseña?',
    footerLink: 'Volver a entrar',
  },
} as const;

export function AuthScreen({ mode, onSubmit }: AuthScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const content = copy[mode];

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await onSubmit(email, password);
      if (mode !== 'sign-in') {
        setNotice(mode === 'sign-up'
          ? 'Cuenta creada. Revisa tu correo y confirma la dirección antes de iniciar sesión.'
          : 'Si existe una cuenta con ese correo, recibirás un enlace para restablecer tu contraseña.');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo completar la solicitud.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.brandRow}>
          <View style={styles.brandMark}><Text style={styles.brandMarkText}>M</Text></View>
          <Text style={styles.brand}>MOMENTIA</Text>
        </View>

        <View style={styles.intro}>
          <Text style={styles.eyebrow}>{content.eyebrow}</Text>
          <Text style={styles.title}>{content.title}</Text>
          <Text style={styles.subtitle}>{content.subtitle}</Text>
        </View>

        <View style={styles.form}>
          <Text style={styles.label}>CORREO ELECTRÓNICO</Text>
          <TextInput
            value={email}
            onChangeText={setEmail}
            placeholder="tu@correo.com"
            placeholderTextColor={colors.textSubtle}
            keyboardType="email-address"
            autoCapitalize="none"
            autoComplete="email"
            textContentType="emailAddress"
            autoCorrect={false}
            editable={!busy}
            style={styles.input}
          />

          {mode !== 'reset' && (
            <>
              <Text style={[styles.label, styles.passwordLabel]}>CONTRASEÑA</Text>
              <TextInput
                value={password}
                onChangeText={setPassword}
                placeholder="Mínimo 8 caracteres"
                placeholderTextColor={colors.textSubtle}
                secureTextEntry
                autoCapitalize="none"
                autoComplete={mode === 'sign-up' ? 'new-password' : 'password'}
                textContentType={mode === 'sign-up' ? 'newPassword' : 'password'}
                editable={!busy}
                style={styles.input}
              />
            </>
          )}

          {mode === 'sign-in' && (
            <Link href="/forgot-password" style={styles.forgot}>¿Olvidaste tu contraseña?</Link>
          )}

          {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
          {!!notice && <Text accessibilityRole="status" style={styles.notice}>{notice}</Text>}

          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void submit()}
            style={({ pressed }) => [styles.button, pressed && !busy && styles.buttonPressed, busy && styles.buttonBusy]}
          >
            {busy ? <ActivityIndicator color={colors.accentText} /> : <Text style={styles.buttonText}>{content.action}</Text>}
          </Pressable>
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>{content.footer}</Text>
          <Link href={mode === 'sign-up' ? '/sign-in' : '/sign-up'} style={styles.footerLink}>
            {content.footerLink}
          </Link>
        </View>
        <Text style={styles.legal}>Al continuar, aceptas nuestros términos y políticas de privacidad.</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  scroll: { flexGrow: 1, paddingHorizontal: 25, paddingTop: 32, paddingBottom: 30 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandMark: { width: 34, height: 34, borderRadius: 11, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  brandMarkText: { color: colors.accentText, fontSize: 19, fontWeight: '900' },
  brand: { color: colors.text, fontSize: 13, fontWeight: '800', letterSpacing: 2.4 },
  intro: { marginTop: 62 },
  eyebrow: { ...typography.eyebrow, color: colors.textMuted },
  title: { ...typography.screenTitle, color: colors.text, marginTop: 13, letterSpacing: -0.8 },
  subtitle: { ...typography.body, color: colors.textSecondary, marginTop: 10, maxWidth: 300 },
  form: { marginTop: 38 },
  label: { color: colors.textMuted, fontSize: 10, fontWeight: '800', letterSpacing: 1.5, marginBottom: 9 },
  passwordLabel: { marginTop: 20 },
  input: { height: 54, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 15, color: colors.text, backgroundColor: colors.surface, fontSize: 15 },
  forgot: { color: colors.accent, fontSize: 12, fontWeight: '700', textAlign: 'right', marginTop: 14 },
  error: { color: colors.danger, fontSize: 13, lineHeight: 19, marginTop: 16 },
  notice: { color: colors.success, fontSize: 13, lineHeight: 19, marginTop: 16 },
  button: { height: 54, borderRadius: radius.md, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', marginTop: 26 },
  buttonPressed: { opacity: 0.85 },
  buttonBusy: { opacity: 0.75 },
  buttonText: { color: colors.accentText, fontSize: 14, fontWeight: '800' },
  footer: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 30 },
  footerText: { color: colors.textSecondary, fontSize: 12 },
  footerLink: { color: colors.accent, fontSize: 12, fontWeight: '800' },
  legal: { color: colors.textSubtle, textAlign: 'center', fontSize: 10, lineHeight: 16, marginTop: 'auto', paddingTop: 36 },
});
