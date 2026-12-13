import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { apiRequest } from '../../src/api/client';
import { pullServerChanges } from '../../src/storage/sync-pull';
import { shouldAutoRedeemRouteToken } from '../../src/storage/event-invite-route';

function extractInviteToken(value: string): string | null {
  const raw = value.trim();
  const match = raw.match(/(?:momentia:\/\/event-invite\/|https?:\/\/[^/]+\/event-invite\/)?([A-Za-z0-9_-]{43})/);
  return match?.[1] ?? null;
}

export default function EventInviteRedemptionScreen() {
  const { token: routeToken } = useLocalSearchParams<{ token: string }>();
  const router = useRouter();
  const [permission, requestPermission] = useCameraPermissions();
  const [manualToken, setManualToken] = useState('');
  const [scanning, setScanning] = useState(String(routeToken) === 'scan');
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');
  const redeemedRef = useRef(false);
  const attemptedRouteTokenRef = useRef<string | null>(null);

  const redeem = useCallback(async (candidate: string) => {
    const cleanToken = extractInviteToken(candidate);
    if (!cleanToken) {
      setError('El código no tiene un formato válido. Escanea otro QR o revisa el enlace.');
      return;
    }
    if (redeemedRef.current || submitting) return;
    redeemedRef.current = true;
    setSubmitting(true);
    setError('');
    setSuccess('');
    setScanning(false);
    try {
      const result = await apiRequest<{ spaceId: string; role: 'member' | 'guest'; uses: number; maxUses: number }>(
        '/event-invitations/links/redeem',
        { method: 'POST', body: JSON.stringify({ token: cleanToken }) },
      );
      let syncWarning = false;
      try {
        await pullServerChanges();
      } catch {
        // The invitation is already redeemed on the server. A local refresh
        // failure must not turn that committed action into a failed redemption.
        syncWarning = true;
      }
      const confirmation = result.role === 'guest'
        ? '¡Listo! Ya tienes acceso de invitado al evento.'
        : '¡Listo! Ya formas parte del evento.';
      setSuccess(syncWarning
        ? confirmation + ' Tu lista no se pudo actualizar ahora; vuelve a Eventos y actualiza cuando recuperes conexión.'
        : confirmation);
    } catch (reason) {
      redeemedRef.current = false;
      setError(reason instanceof Error ? reason.message : 'No se pudo validar la invitación.');
    } finally {
      setSubmitting(false);
    }
  }, [submitting]);

  useEffect(() => {
    const value = Array.isArray(routeToken) ? routeToken[0] : routeToken;
    if (shouldAutoRedeemRouteToken(attemptedRouteTokenRef.current, value)) {
      attemptedRouteTokenRef.current = value;
      void redeem(value);
    }
  }, [routeToken, redeem]);

  const onBarcodeScanned = ({ data }: { data: string }) => {
    if (!scanning || submitting || redeemedRef.current) return;
    const candidate = extractInviteToken(data);
    if (!candidate) {
      setError('Este QR no parece ser una invitación de Momentia.');
      return;
    }
    void redeem(candidate);
  };

  const startScan = async () => {
    setError('');
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) {
        setError('Necesitas permitir el acceso a la cámara para escanear invitaciones.');
        return;
      }
    }
    redeemedRef.current = false;
    setScanning(true);
  };

  const reset = () => {
    redeemedRef.current = false;
    setSuccess('');
    setError('');
    setManualToken('');
    setScanning(false);
  };

  return (
    <ScrollView style={styles.safe} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.back}>
        <Text style={styles.backText}>‹  Volver</Text>
      </Pressable>
      <Text style={styles.eyebrow}>MOMENTIA / INVITACIONES</Text>
      <Text style={styles.title}>Únete a un evento</Text>
      <Text style={styles.subtitle}>Escanea el código QR o pega el enlace/código que te compartieron. Momentia comprobará que la invitación siga activa.</Text>

      {scanning ? (
        <View style={styles.cameraFrame}>
          <CameraView
            style={styles.camera}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={onBarcodeScanned}
          />
          <View pointerEvents="none" style={styles.scanOverlay}>
            <View style={styles.scanBox} />
            <Text style={styles.scanHint}>Centra el código QR dentro del recuadro</Text>
          </View>
        </View>
      ) : null}

      {submitting ? (
        <View style={styles.status}>
          <ActivityIndicator color="#D6E4FF" />
          <Text style={styles.statusText}>Validando invitación y actualizando tus eventos…</Text>
        </View>
      ) : null}
      {!!success ? (
        <View style={styles.success}>
          <Text style={styles.successTitle}>Invitación aceptada</Text>
          <Text style={styles.successText}>{success}</Text>
          <Pressable accessibilityRole="button" onPress={() => router.replace('/(tabs)/events')} style={styles.primary}>
            <Text style={styles.primaryText}>Ver mis eventos</Text>
          </Pressable>
        </View>
      ) : null}
      {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}

      {!success ? (
        <>
          <Pressable accessibilityRole="button" disabled={submitting} onPress={() => void startScan()} style={styles.primary}>
            <Text style={styles.primaryText}>{scanning ? 'Escaneando…' : 'Abrir escáner QR'}</Text>
          </Pressable>
          {scanning ? <Pressable accessibilityRole="button" onPress={() => setScanning(false)} style={styles.secondary}><Text style={styles.secondaryText}>Cerrar cámara</Text></Pressable> : null}
          <Text style={styles.separator}>O introduce el código manualmente</Text>
          <TextInput
            value={manualToken}
            onChangeText={setManualToken}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!submitting}
            placeholder="Pega el código o enlace de invitación"
            placeholderTextColor="#8793A7"
            style={styles.input}
          />
          <Pressable accessibilityRole="button" disabled={submitting || !manualToken.trim()} onPress={() => void redeem(manualToken)} style={[styles.primary, (!manualToken.trim() || submitting) && styles.disabled]}>
            <Text style={styles.primaryText}>Validar invitación</Text>
          </Pressable>
        </>
      ) : (
        <Pressable accessibilityRole="button" onPress={reset} style={styles.secondary}><Text style={styles.secondaryText}>Usar otra invitación</Text></Pressable>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#10131A' },
  content: { flexGrow: 1, padding: 22, paddingTop: 28, paddingBottom: 42 },
  back: { paddingVertical: 8, marginBottom: 26 },
  backText: { color: '#D6E4FF', fontSize: 13, fontWeight: '700' },
  eyebrow: { color: '#98A5BA', fontSize: 10, fontWeight: '800', letterSpacing: 1.5 },
  title: { color: '#FFFFFF', fontSize: 28, fontWeight: '900', marginTop: 12 },
  subtitle: { color: '#AAB4C5', fontSize: 13, lineHeight: 20, marginTop: 8, marginBottom: 20 },
  cameraFrame: { height: 310, overflow: 'hidden', borderRadius: 18, backgroundColor: '#05070B', marginBottom: 16 },
  camera: { flex: 1 },
  scanOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  scanBox: { width: 220, height: 220, borderWidth: 3, borderColor: '#D6E4FF', borderRadius: 18, backgroundColor: 'transparent' },
  scanHint: { color: '#FFFFFF', fontSize: 11, fontWeight: '700', marginTop: 14, textShadowColor: '#000000', textShadowRadius: 5 },
  primary: { minHeight: 50, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, borderRadius: 12, backgroundColor: '#D6E4FF', marginTop: 10 },
  primaryText: { color: '#10131A', fontSize: 13, fontWeight: '900' },
  secondary: { minHeight: 46, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, borderRadius: 12, backgroundColor: '#30394A', marginTop: 10 },
  secondaryText: { color: '#D6E4FF', fontSize: 12, fontWeight: '800' },
  separator: { color: '#98A5BA', fontSize: 11, textAlign: 'center', marginTop: 24, marginBottom: 12 },
  input: { minHeight: 52, borderWidth: 1, borderColor: '#3A4558', borderRadius: 12, paddingHorizontal: 14, color: '#FFFFFF', backgroundColor: '#1A202C', fontSize: 12 },
  disabled: { opacity: 0.55 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 12, backgroundColor: '#1A202C', marginBottom: 12 },
  statusText: { flex: 1, color: '#D6E4FF', fontSize: 11, lineHeight: 17 },
  error: { color: '#F0A09A', fontSize: 12, lineHeight: 18, padding: 12, borderRadius: 10, backgroundColor: '#2B2026', marginBottom: 10 },
  success: { padding: 16, borderRadius: 14, backgroundColor: '#1A2A28', marginBottom: 12 },
  successTitle: { color: '#FFFFFF', fontSize: 15, fontWeight: '900' },
  successText: { color: '#B8D8CE', fontSize: 12, lineHeight: 18, marginTop: 6 },
});
