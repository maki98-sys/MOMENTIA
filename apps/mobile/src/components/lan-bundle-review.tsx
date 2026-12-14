import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import type { LanAuthorizationScope } from '../storage/lan-authenticated-connection';
import {
  discardStagedLanBundle,
  listStagedLanBundles,
  type LanBundleInboxRecord,
} from '../storage/lan-bundle-inbox';
import { importStagedLanBundle } from '../storage/lan-bundle-import';
import { getLocalDatabase } from '../storage/database';
import { getCachedSyncSection, refreshAuthorizedSnapshot } from '../storage/sync-pull';

type SpaceRecord = {
  id: string;
  type: 'EVENT' | 'CIRCLE' | 'COUPLE';
  status: 'active' | 'archived' | 'closed';
};

type Props = {
  scope: LanAuthorizationScope;
  spaceName: string;
};

function formatReceivedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Fecha no disponible';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

async function isScopeActive(scope: LanAuthorizationScope): Promise<boolean> {
  const spaces = await getCachedSyncSection<SpaceRecord>('spaces');
  if (scope.type !== 'ALBUM') {
    return spaces.some(space => space.id === scope.id && space.type === scope.type && space.status === 'active');
  }
  const albums = await getCachedSyncSection<{ album_id: string; space_id: string }>('albums');
  const album = albums.find(item => item.album_id === scope.id);
  return Boolean(album && spaces.some(space => space.id === album.space_id && space.status === 'active'));
}

async function hasCurrentOrCachedScopeAccess(scope: LanAuthorizationScope): Promise<boolean> {
  try {
    await refreshAuthorizedSnapshot();
  } catch (error) {
    if (error instanceof ApiError || !(error instanceof TypeError)) return false;
  }
  return isScopeActive(scope);
}

export function LanBundleReview({ scope, spaceName }: Props) {
  const [items, setItems] = useState<LanBundleInboxRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      if (!await hasCurrentOrCachedScopeAccess(scope)) {
        setItems([]);
        return;
      }
      setItems(await listStagedLanBundles(scope));
    } catch {
      Alert.alert('Bandeja LAN', 'No se pudo consultar la bandeja local.');
    } finally {
      setLoading(false);
    }
  }, [scope.type, scope.id]);

  useEffect(() => { void reload(); }, [reload]);

  const preview = (item: LanBundleInboxRecord) => {
    try {
      const bundle = JSON.parse(item.payload_json) as { exportedAt?: string; sections?: Record<string, unknown> };
      const sections = bundle.sections ?? {};
      const counts = ['spaces', 'posts', 'timeline', 'albums'].map(section => {
        const rows = Array.isArray(sections[section]) ? sections[section] as unknown[] : [];
        return { section, count: rows.length };
      });
      const postRows = Array.isArray(sections.posts) ? sections.posts as Array<Record<string, unknown>> : [];
      const samples = postRows.slice(0, 3).map(row => typeof row.body === 'string' ? row.body.slice(0, 140) : '[Publicación sin texto]');
      const mediaFiles = Array.isArray((bundle as { mediaFiles?: unknown[] }).mediaFiles) ? (bundle as { mediaFiles: Array<{fileName?:string}> }).mediaFiles : [];
      counts.push({ section: 'mediaFiles', count: mediaFiles.length });
      return { exportedAt: bundle.exportedAt, counts, samples, mediaNames: mediaFiles.map(file => file.fileName ?? 'Fotografía') };
    } catch {
      return null;
    }
  };

  const importItem = async (item: LanBundleInboxRecord) => {
    setBusyId(item.transfer_id);
    try {
      // Prefer a fresh server authorization. If the network is unavailable, permit
      // a previously cached active membership for this explicitly paired LAN transfer.
      let offlineAuthorization = false;
      try {
        await refreshAuthorizedSnapshot();
      } catch (error) {
        if (error instanceof ApiError || !(error instanceof TypeError)) throw error;
        offlineAuthorization = true;
      }
      const stillAuthorized = await isScopeActive(scope);
      if (!stillAuthorized) {
        throw new Error('No existe una membresía activa en el servidor ni en la copia local. El paquete permanece pendiente.');
      }
      const result = await importStagedLanBundle(
        item.transfer_id,
        scope,
        getLocalDatabase,
      );
      Alert.alert(
        result.state === 'IMPORTED' ? 'Paquete importado' : 'Paquete ya importado',
        result.state === 'IMPORTED'
          ? `Se guardaron ${result.recordCount} registros en el almacenamiento local separado de Momentia. ${offlineAuthorization ? 'Se utilizó la última membresía activa almacenada porque no había internet. ' : ''}No se publicaron ni se sincronizaron con el servidor.`
          : 'Este paquete ya había sido importado anteriormente.',
      );
      await reload();
    } catch (error) {
      Alert.alert('No se pudo importar', error instanceof Error ? error.message : 'Error inesperado.');
    } finally {
      setBusyId(null);
    }
  };

  const discardItem = async (item: LanBundleInboxRecord) => {
    Alert.alert(
      'Descartar paquete',
      'Se eliminará esta copia pendiente de este dispositivo. No se modificará el dispositivo emisor.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Descartar',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setBusyId(item.transfer_id);
              try {
                await discardStagedLanBundle(item.transfer_id, scope);
                await reload();
              } catch {
                Alert.alert('No se pudo descartar', 'El paquete sigue en la bandeja local.');
              } finally {
                setBusyId(null);
              }
            })();
          },
        },
      ],
    );
  };

  return (
    <View style={styles.container}>
      <View style={styles.headingRow}>
        <Text style={styles.heading}>Paquetes recibidos por LAN</Text>
        <Pressable accessibilityRole="button" onPress={() => void reload()} disabled={loading || busyId !== null}>
          <Text style={styles.refresh}>Actualizar</Text>
        </Pressable>
      </View>
      <Text style={styles.caption}>Solo se muestran paquetes de este espacio. La importación requiere acceso activo confirmado por el servidor o una membresía activa guardada cuando no hay conexión.</Text>
      {loading ? <ActivityIndicator color="#AAB4C5" style={styles.loader} /> : null}
      {!loading && items.length === 0 ? <Text style={styles.empty}>No hay paquetes pendientes para este espacio.</Text> : null}
      {items.map(item => (
        <View key={item.transfer_id} style={styles.item}>
          <Text style={styles.itemTitle}>Paquete de {spaceName}</Text>
          <Text style={styles.meta}>{formatReceivedAt(item.received_at)} · {(item.byte_length / 1024).toFixed(1)} KB</Text>
          <Text style={styles.id}>ID: {item.transfer_id}</Text>
          <Pressable accessibilityRole="button" onPress={() => setExpandedId(expandedId === item.transfer_id ? null : item.transfer_id)} style={styles.previewToggle}>
            <Text style={styles.previewToggleText}>{expandedId === item.transfer_id ? 'Ocultar vista previa' : 'Ver contenido antes de importar'}</Text>
          </Pressable>
          {expandedId === item.transfer_id ? (() => {
            const summary = preview(item);
            return summary ? (
              <View style={styles.preview}>
                <Text style={styles.previewTitle}>Vista previa · contenido no confiable del dispositivo emisor</Text>
                <Text style={styles.previewMeta}>Exportado: {summary.exportedAt ? formatReceivedAt(summary.exportedAt) : 'Fecha no disponible'}</Text>
                {summary.counts.map(entry => <Text key={entry.section} style={styles.previewMeta}>{entry.section}: {entry.count} registros</Text>)}
                {summary.samples.map((sample, index) => <Text key={index} style={styles.previewSample} numberOfLines={3}>{sample}</Text>)}
                {summary.mediaNames.map((name, index) => <Text key={'media-'+index} style={styles.previewMeta}>Fotografía: {name}</Text>)}
              </View>
            ) : <Text style={styles.previewError}>No se pudo leer la vista previa. El paquete permanece pendiente.</Text>;
          })() : null}
          {busyId === item.transfer_id ? (
            <ActivityIndicator color="#FFFFFF" style={styles.loader} />
          ) : (
            <View style={styles.actions}>
              <Pressable accessibilityRole="button" onPress={() => void importItem(item)} style={styles.primary}>
                <Text style={styles.primaryText}>Verificar acceso e importar</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => discardItem(item)} style={styles.secondary}>
                <Text style={styles.secondaryText}>Descartar</Text>
              </Pressable>
            </View>
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 14, padding: 14, borderRadius: 14, backgroundColor: '#151B26', borderWidth: 1, borderColor: '#3A465A' },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  heading: { color: '#E7ECF4', fontSize: 12, fontWeight: '800', flex: 1 },
  refresh: { color: '#A9C7FF', fontSize: 11, fontWeight: '700' },
  caption: { color: '#98A5BA', fontSize: 11, lineHeight: 16, marginTop: 7 },
  loader: { marginVertical: 10 },
  empty: { color: '#8792A5', fontSize: 11, marginTop: 10 },
  item: { marginTop: 10, padding: 12, borderRadius: 10, backgroundColor: '#202938' },
  itemTitle: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  meta: { color: '#AAB4C5', fontSize: 10, marginTop: 5 },
  id: { color: '#8792A5', fontSize: 9, marginTop: 4 },
  previewToggle: { marginTop: 9, alignSelf: 'flex-start' },
  previewToggleText: { color: '#A9C7FF', fontSize: 10, fontWeight: '700' },
  preview: { marginTop: 9, padding: 9, borderRadius: 8, backgroundColor: '#151B26' },
  previewTitle: { color: '#E8C995', fontSize: 10, fontWeight: '800', marginBottom: 5 },
  previewMeta: { color: '#AAB4C5', fontSize: 10, marginTop: 3 },
  previewSample: { color: '#D2D9E5', fontSize: 10, lineHeight: 15, marginTop: 7 },
  previewError: { color: '#E8B4A8', fontSize: 10, marginTop: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  primary: { backgroundColor: '#345B91', borderRadius: 8, paddingHorizontal: 11, paddingVertical: 9 },
  primaryText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  secondary: { backgroundColor: '#343D4C', borderRadius: 8, paddingHorizontal: 11, paddingVertical: 9 },
  secondaryText: { color: '#E7ECF4', fontSize: 10, fontWeight: '700' },
});
