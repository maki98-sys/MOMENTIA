import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { colors, radius, spacing, typography } from '../src/theme/tokens';
import { enqueueSyncOperation, listSyncOperations, syncPendingOperations } from '../src/storage/offline-queue';
import { refreshAuthorizedSnapshot } from '../src/storage/sync-pull';
import { listMediaDrafts, MediaDraft } from '../src/storage/media-drafts';
import { apiRequest } from '../src/api/client';

type Audience = 'public' | 'followers' | 'private';

const audiences: Array<{ value: Audience; label: string; description: string }> = [
  { value: 'followers', label: 'Seguidores', description: 'Personas que te siguen' },
  { value: 'public', label: 'Público', description: 'Visible para todos' },
  { value: 'private', label: 'Solo yo', description: 'Un recuerdo privado' },
];

export default function ComposePostScreen() {
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<Audience>('followers');
  const [submitting, setSubmitting] = useState(false);
  const [readyMedia, setReadyMedia] = useState<MediaDraft[]>([]);
  const [selectedMediaId, setSelectedMediaId] = useState<string | null>(null);
  const [loadingMedia, setLoadingMedia] = useState(true);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const drafts = await listMediaDrafts();
        const candidates = drafts.filter(item => item.remote_media_asset_id && item.sync_state === 'SYNCED');
        const checks = await Promise.all(candidates.map(async item => {
          try {
            const asset = await apiRequest<{ status: string }>(`/media/assets/${encodeURIComponent(item.remote_media_asset_id!)}`);
            return asset.status === 'ready' ? item : null;
          } catch { return null; }
        }));
        if (active) setReadyMedia(checks.filter((item): item is MediaDraft => item !== null));
      } finally { if (active) setLoadingMedia(false); }
    })();
    return () => { active = false; };
  }, []);

  const publish = async () => {
    const text = body.trim();
    if (!text && !selectedMediaId) {
      Alert.alert('Escribe algo primero', 'Añade un texto para compartir tu momento.');
      return;
    }
    if (text.length > 5000) {
      Alert.alert('Texto demasiado largo', 'Las publicaciones admiten hasta 5.000 caracteres.');
      return;
    }
    if (submitting) return;

    setSubmitting(true);
    try {
      const operationId = await enqueueSyncOperation({
        entityId: `local-post-${Date.now()}`,
        type: 'post.create',
        payload: { body: text || null, ...(selectedMediaId ? { mediaAssetId: selectedMediaId } : {}), audience },
      });

      // Try to send immediately. If the device is offline, the durable queue
      // retains the same idempotency key for a later retry.
      try { await syncPendingOperations(); } catch { /* queue remains durable */ }

      const operations = await listSyncOperations(100);
      const operation = operations.find(item => item.operation_id === operationId);

      if (operation?.state === 'FAILED_PERMANENT') {
        throw new Error(operation.last_error || 'El servidor rechazó la publicación.');
      }

      if (operation?.state === 'SYNCED') {
        try { await refreshAuthorizedSnapshot(); } catch { /* publication is already committed */ }
        Alert.alert('Publicación compartida', 'Tu publicación ya está guardada en MOMENTIA.', [
          { text: 'Continuar', onPress: () => router.replace('/(tabs)') },
        ]);
      } else {
        Alert.alert(
          'Guardada en este dispositivo',
          'No hay conexión disponible o la sincronización está pendiente. MOMENTIA la enviará automáticamente cuando pueda conectarse.',
          [{ text: 'Entendido', onPress: () => router.replace('/(tabs)') }],
        );
      }
    } catch (error) {
      Alert.alert(
        'No se pudo publicar',
        error instanceof Error ? error.message : 'Inténtalo de nuevo.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.safe}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.topBar}>
          <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.backButton}>
            <Text style={styles.backText}>‹  Volver</Text>
          </Pressable>
          <Text style={styles.brand}>MOMENTIA</Text>
        </View>

        <Text style={styles.eyebrow}>SOCIAL / NUEVA PUBLICACIÓN</Text>
        <Text style={styles.title}>Comparte tu momento</Text>
        <Text style={styles.subtitle}>Las cosas pequeñas también merecen quedarse.</Text>

        <View style={styles.editorCard}>
          <Text style={styles.label}>¿QUÉ QUIERES COMPARTIR?</Text>
          <TextInput
            value={body}
            onChangeText={setBody}
            placeholder="Escribe algo que quieras recordar..."
            placeholderTextColor={colors.textSubtle}
            multiline
            maxLength={5000}
            textAlignVertical="top"
            editable={!submitting}
            style={styles.editor}
            accessibilityLabel="Texto de la publicación"
          />
          <Text style={styles.counter}>{body.length.toLocaleString()} / 5.000</Text>
        </View>

        <Text style={styles.sectionTitle}>Añadir fotografía</Text>
        {loadingMedia ? <ActivityIndicator color={colors.accent} /> : readyMedia.length ? readyMedia.map(item => {
          const selected = selectedMediaId === item.remote_media_asset_id;
          return <Pressable key={item.draft_id} disabled={submitting} onPress={() => setSelectedMediaId(selected ? null : item.remote_media_asset_id ?? null)} style={[styles.audienceOption, selected && styles.audienceSelected]}><View style={styles.audienceCopy}><Text style={styles.audienceLabel}>{item.file_name}</Text><Text style={styles.audienceDescription}>{selected ? 'Fotografía seleccionada' : 'Fotografía aprobada y lista para publicar'}</Text></View></Pressable>;
        }) : <Text style={styles.privacyNote}>No hay fotografías aprobadas disponibles. Las imágenes recién sincronizadas deben superar la revisión antes de poder publicarse.</Text>}

        <Text style={styles.sectionTitle}>¿Quién puede verlo?</Text>
        <View style={styles.audienceList}>
          {audiences.map(option => {
            const selected = audience === option.value;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                onPress={() => setAudience(option.value)}
                disabled={submitting}
                style={[styles.audienceOption, selected && styles.audienceSelected]}
              >
                <View style={styles.radioOuter}>
                  {selected ? <View style={styles.radioInner} /> : null}
                </View>
                <View style={styles.audienceCopy}>
                  <Text style={styles.audienceLabel}>{option.label}</Text>
                  <Text style={styles.audienceDescription}>{option.description}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.footer}>
          <Text style={styles.privacyNote}>
            La privacidad se comprueba en el servidor. Si estás sin conexión, la publicación queda en la cola local del dispositivo y se sincroniza después.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: submitting }}
            disabled={submitting}
            onPress={() => void publish()}
            style={({ pressed }) => [styles.publishButton, pressed && styles.pressed, submitting && styles.disabled]}
          >
            {submitting
              ? <ActivityIndicator color={colors.accentText} />
              : <Text style={styles.publishText}>Compartir publicación</Text>}
          </Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { flexGrow: 1, paddingHorizontal: 22, paddingTop: 24, paddingBottom: 34 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 36 },
  backButton: { paddingVertical: 8, paddingRight: 12 },
  backText: { color: colors.accent, fontSize: 13, fontWeight: '700' },
  brand: { color: colors.textMuted, fontSize: 10, fontWeight: '800', letterSpacing: 2 },
  eyebrow: { ...typography.eyebrow, color: colors.textMuted },
  title: { ...typography.screenTitle, color: colors.text, marginTop: 10 },
  subtitle: { ...typography.body, color: colors.textSecondary, marginTop: 8 },
  editorCard: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.lg, padding: spacing.lg, marginTop: 28 },
  label: { color: colors.textMuted, fontSize: 10, fontWeight: '800', letterSpacing: 1.5 },
  editor: { color: colors.text, fontSize: 16, lineHeight: 24, minHeight: 170, paddingTop: 16 },
  counter: { color: colors.textSubtle, fontSize: 10, textAlign: 'right', marginTop: 8 },
  sectionTitle: { color: colors.text, fontSize: 16, fontWeight: '800', marginTop: 28, marginBottom: 12 },
  audienceList: { gap: 9 },
  audienceOption: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, padding: 14 },
  audienceSelected: { borderColor: colors.accent, backgroundColor: colors.surfaceElevated },
  radioOuter: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: colors.textMuted, alignItems: 'center', justifyContent: 'center' },
  radioInner: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.accent },
  audienceCopy: { marginLeft: 12 },
  audienceLabel: { color: colors.text, fontSize: 13, fontWeight: '700' },
  audienceDescription: { color: colors.textMuted, fontSize: 11, marginTop: 3 },
  footer: { marginTop: 'auto', paddingTop: 28 },
  privacyNote: { color: colors.textSubtle, fontSize: 11, lineHeight: 17 },
  publishButton: { minHeight: 54, borderRadius: radius.md, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', marginTop: 18 },
  publishText: { color: colors.accentText, fontSize: 14, fontWeight: '800' },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.7 },
});
