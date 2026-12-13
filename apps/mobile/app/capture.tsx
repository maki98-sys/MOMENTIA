import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { listMediaDrafts, MediaDraft, saveMediaDraft } from '../src/storage/media-drafts';
import { syncPendingMedia } from '../src/storage/media-sync';
import { getSelectedCaptureAssets, MAX_LIBRARY_PHOTO_SELECTION } from '../src/storage/media-selection';
import { apiRequest } from '../src/api/client';

export default function CaptureScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ spaceId?: string; albumId?: string }>();
  const targetSpaceId = typeof params.spaceId === 'string' ? params.spaceId : '';
  const targetAlbumId = typeof params.albumId === 'string' ? params.albumId : '';
  const [drafts, setDrafts] = useState<MediaDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');

  const refresh = useCallback(async () => {
    try { setDrafts(await listMediaDrafts()); }
    catch { Alert.alert('Almacenamiento', 'No se pudieron cargar tus recuerdos locales.'); }
  }, []);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  const synchronize = async () => {
    try {
      setBusy(true);
      setSyncMessage('Preparando fotografías…');
      const results = await syncPendingMedia({ forceRetry: true });
      const uploaded = results.filter(item => item.state === 'SYNCED').length;
      const failed = results.filter(item => item.state === 'FAILED').length;
      const skipped = results.filter(item => item.state === 'SKIPPED').length;
      setSyncMessage(`${uploaded} fotografía(s) aprobada(s) y lista(s); ${failed} con error; ${skipped} pendiente(s) de revisión, reintento o conexión.`);
      await refresh();
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : 'No se pudo iniciar la sincronización.');
    } finally {
      setBusy(false);
    }
  };

  const capture = async (source: 'camera' | 'library') => {
    try {
      setBusy(true);
      const permission = source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Permiso necesario', source === 'camera' ? 'Autoriza la cámara para tomar una foto.' : 'Autoriza el acceso a tus fotos para elegir una imagen.');
        return;
      }
      const result = source === 'camera'
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.9 })
        : await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images'],
            quality: 0.9,
            allowsMultipleSelection: true,
            selectionLimit: MAX_LIBRARY_PHOTO_SELECTION,
          });
      if (result.canceled) return;
      const selectedAssets = getSelectedCaptureAssets(source, result.assets ?? []);
      if (!selectedAssets.length) return;

      let saved = 0;
      const savedDraftIds: string[] = [];
      let failed = 0;
      let firstError = '';
      for (const asset of selectedAssets) {
        try {
          const draft = await saveMediaDraft(asset);
          savedDraftIds.push(draft.draft_id);
          saved += 1;
        } catch (error) {
          failed += 1;
          if (!firstError) firstError = error instanceof Error ? error.message : 'Error al guardar una fotografía.';
        }
      }
      await refresh();

      // Start the durable upload pipeline immediately after capture/selection.
      // If the device is offline, the queue keeps the drafts for the orchestrator.
      let syncSummary = '';
      if (saved > 0) {
        setSyncMessage('Fotografías guardadas. Iniciando carga y procesamiento…');
        try {
          const results = await syncPendingMedia();
          const ready = results.filter(item => item.state === 'SYNCED').length;
          const failedUploads = results.filter(item => item.state === 'FAILED').length;
          const pending = results.filter(item => item.state === 'SKIPPED').length;
          let attached = 0;
          let attachFailures = 0;
          if (targetSpaceId && targetAlbumId) {
            const currentDrafts = await listMediaDrafts();
            const syncedDrafts = currentDrafts.filter(draft =>
              savedDraftIds.includes(draft.draft_id) &&
              draft.sync_state === 'SYNCED' &&
              typeof draft.remote_media_asset_id === 'string' &&
              draft.remote_media_asset_id.length > 0
            );
            for (const draft of syncedDrafts) {
              try {
                await apiRequest(
                  `/spaces/${encodeURIComponent(targetSpaceId)}/albums/${encodeURIComponent(targetAlbumId)}/items`,
                  { method: 'POST', body: JSON.stringify({ mediaAssetId: draft.remote_media_asset_id }) },
                );
                attached += 1;
              } catch {
                attachFailures += 1;
              }
            }
          }
          const albumSummary = targetAlbumId
            ? ` ${attached} añadida(s) al álbum; ${attachFailures} pendiente(s) de añadir.`
            : '';
          syncSummary = ` Carga iniciada: ${ready} lista(s), ${pending} pendiente(s) de conexión/revisión y ${failedUploads} con error.${albumSummary}`;
          await refresh();
        } catch (error) {
          syncSummary = ` Las fotografías permanecen guardadas y se reintentarán: ${error instanceof Error ? error.message : 'sincronización no disponible'}.`;
        }
        setSyncMessage(syncSummary.trim());
      }

      if (failed > 0) {
        Alert.alert(
          'Selección guardada parcialmente',
          `${saved} fotografía(s) guardada(s); ${failed} no se pudieron guardar. ${firstError}${syncSummary}`,
        );
      } else {
        Alert.alert(
          'Fotografías guardadas',
          `${saved} fotografía(s) conservada(s) en Momentia.${syncSummary}`,
        );
      }
    } catch (error) {
      Alert.alert('No se pudo guardar', error instanceof Error ? error.message : 'Inténtalo nuevamente.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable onPress={() => router.back()}><Text style={styles.back}>‹  Volver</Text></Pressable>
        <Text style={styles.eyebrow}>MOMENTIA / CAPTURA</Text>
        <Text style={styles.title}>Guardar un momento</Text>
        <Text style={styles.subtitle}>Toma una fotografía o elige una de tu galería. Se conservará en el almacenamiento privado de este dispositivo.</Text>
        <View style={styles.actions}>
          <Pressable disabled={busy} style={styles.primary} onPress={() => void capture('camera')}>
            <Text style={styles.primaryText}>Abrir cámara</Text>
          </Pressable>
          <Pressable disabled={busy} style={styles.secondary} onPress={() => void capture('library')}>
            <Text style={styles.secondaryText}>Elegir de galería</Text>
          </Pressable>
        </View>
        {busy ? <ActivityIndicator color="#FFFFFF" style={{ marginTop: 18 }} /> : null}
        <Pressable disabled={busy || drafts.every(item => item.sync_state === 'SYNCED' || item.is_terminal === 1)} style={styles.syncButton} onPress={() => void synchronize()}>
          <Text style={styles.primaryText}>{busy ? 'Procesando…' : 'Sincronizar fotografías pendientes'}</Text>
        </Pressable>
        {syncMessage ? <Text style={styles.syncMessage}>{syncMessage}</Text> : null}
        <Text style={styles.sectionTitle}>Mis recuerdos ({drafts.length})</Text>
        {drafts.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Todavía no hay fotografías</Text>
            <Text style={styles.emptyText}>Tus fotografías se guardan primero en este dispositivo. Cuando tengas conexión, podrás sincronizar las que sigan pendientes.</Text>
          </View>
        ) : (
          <View style={styles.gallery}>
            {drafts.map(item => (
              <View key={item.draft_id} style={styles.photoCard}>
                <Image source={{ uri: item.local_uri }} style={styles.photo} />
                <Text style={styles.photoName} numberOfLines={1}>{item.file_name}</Text>
                <Text style={item.is_terminal === 1 ? styles.errorLabel : item.sync_state === 'SYNCED' ? styles.syncedLabel : item.sync_state === 'FAILED' ? styles.errorLabel : item.sync_state === 'UPLOADING' ? styles.uploadingLabel : styles.localLabel}>{item.is_terminal === 1 ? (item.last_error?.toLowerCase().includes('rechaz') ? 'RECHAZADA · NO SE REINTENTARÁ' : 'ERROR DEFINITIVO · NO SE REINTENTARÁ') : item.sync_state === 'SYNCED' ? 'APROBADA · LISTA PARA EL ÁLBUM' : item.sync_state === 'FAILED' ? 'ERROR · REINTENTO PROGRAMADO' : item.sync_state === 'UPLOADING' ? 'CARGA INTERRUMPIDA O EN CURSO' : 'SOLO EN ESTE DISPOSITIVO'}</Text>
                {item.attempt_count > 0 ? <Text style={styles.metaText}>Intentos: {item.attempt_count}</Text> : null}
                {item.next_retry_at ? <Text style={styles.metaText}>Próximo intento: {new Date(item.next_retry_at).toLocaleString()}</Text> : null}
                {item.last_error ? <Text style={styles.errorText} numberOfLines={2}>{item.last_error}</Text> : null}
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#10131A' },
  content: { padding: 22, paddingBottom: 44 },
  back: { color: '#B8C0CF', fontSize: 15, marginBottom: 28 },
  eyebrow: { color: '#98A5BA', fontSize: 10, letterSpacing: 2, fontWeight: '700' },
  title: { color: '#FFFFFF', fontSize: 29, fontWeight: '800', marginTop: 10 },
  subtitle: { color: '#AAB4C5', fontSize: 14, lineHeight: 21, marginTop: 8 },
  actions: { gap: 12, marginTop: 26 },
  primary: { backgroundColor: '#FFFFFF', padding: 16, borderRadius: 14, alignItems: 'center' },
  primaryText: { color: '#10131A', fontWeight: '800' },
  secondary: { backgroundColor: '#1A202C', borderColor: '#394457', borderWidth: 1, padding: 16, borderRadius: 14, alignItems: 'center' },
  secondaryText: { color: '#FFFFFF', fontWeight: '700' },
  syncButton: { backgroundColor: '#D6E4FF', padding: 15, borderRadius: 14, alignItems: 'center', marginTop: 16 },
  syncMessage: { color: '#C7D1E0', fontSize: 12, lineHeight: 18, marginTop: 10 },
  sectionTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '700', marginTop: 28, marginBottom: 14 },
  empty: { backgroundColor: '#1A202C', borderRadius: 18, borderWidth: 1, borderColor: '#30394A', padding: 22 },
  emptyTitle: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  emptyText: { color: '#AAB4C5', fontSize: 13, lineHeight: 20, marginTop: 8 },
  gallery: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  photoCard: { width: '47%', backgroundColor: '#1A202C', borderRadius: 14, padding: 8, borderColor: '#30394A', borderWidth: 1 },
  photo: { width: '100%', aspectRatio: 1, borderRadius: 10, backgroundColor: '#252D3B' },
  photoName: { color: '#FFFFFF', fontSize: 11, marginTop: 8 },
  localLabel: { color: '#E5C27B', fontSize: 9, fontWeight: '800', marginTop: 5, letterSpacing: 0.5 },
  syncedLabel: { color: '#9BC7A5', fontSize: 9, fontWeight: '800', marginTop: 5, letterSpacing: 0.4 },
  errorLabel: { color: '#F0A09A', fontSize: 9, fontWeight: '800', marginTop: 5, letterSpacing: 0.4 },
  uploadingLabel: { color: '#A9C7F5', fontSize: 9, fontWeight: '800', marginTop: 5, letterSpacing: 0.4 },
  metaText: { color: '#AAB4C5', fontSize: 10, marginTop: 4 },
  errorText: { color: '#F0A09A', fontSize: 10, lineHeight: 14, marginTop: 5 },
});
