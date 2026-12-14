import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../api/client';
import type { LanAuthorizationScope } from '../storage/lan-authenticated-connection';
import {
  getImportedLanBundleRecords,
  listImportedLanBundles,
  type ImportedLanBundleRecord,
  type ImportedLanBundleSummary,
} from '../storage/lan-bundle-import';
import { getLocalDatabase } from '../storage/database';
import { getCachedSyncSection, refreshAuthorizedSnapshot } from '../storage/sync-pull';

type SpaceRecord = {
  id: string;
  type: 'EVENT' | 'CIRCLE' | 'COUPLE';
  status: 'active' | 'archived' | 'closed';
};

type Props = {
  scope: LanAuthorizationScope;
};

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

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Fecha no disponible';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function recordText(record: ImportedLanBundleRecord): string {
  try {
    const value = JSON.parse(record.payload_json) as Record<string, unknown>;
    for (const key of ['body', 'text', 'caption', 'title', 'name', 'description']) {
      if (typeof value[key] === 'string' && value[key].trim()) {
        return value[key].trim().slice(0, 360);
      }
    }
    return JSON.stringify(value).slice(0, 360);
  } catch {
    return 'Registro local ilegible';
  }
}

/**
 * Imported LAN content is shown only after a fresh server snapshot confirms
 * current active membership. It remains visibly separate from server content.
 */
export function LanImportedBundles({ scope }: Props) {
  const [bundles, setBundles] = useState<ImportedLanBundleSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [records, setRecords] = useState<ImportedLanBundleRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setAuthorized(false);
    setNotice(null);
    setSelectedId(null);
    setRecords([]);
    try {
      const active = await hasCurrentOrCachedScopeAccess(scope);
      if (!active) {
        setBundles([]);
        setNotice('El servidor no confirma acceso activo. El contenido importado permanece oculto.');
        return;
      }
      const rows = await listImportedLanBundles(scope, getLocalDatabase);
      setBundles(rows);
      setAuthorized(true);
      setNotice(null);
    } catch {
      setBundles([]);
      setNotice('No se pudo verificar el acceso con el servidor. El contenido importado permanece oculto.');
    } finally {
      setLoading(false);
    }
  }, [scope.type, scope.id]);

  useEffect(() => { void reload(); }, [reload]);

  const openBundle = async (bundle: ImportedLanBundleSummary) => {
    setBusy(true);
    setNotice(null);
    try {
      // Re-check membership immediately before reading peer-supplied records.
      await refreshAuthorizedSnapshot();
      const active = await isScopeActive(scope);
      if (!active) {
        setAuthorized(false);
        setBundles([]);
        setRecords([]);
        setSelectedId(null);
        setNotice('El servidor ya no confirma acceso activo. El contenido importado permanece oculto.');
        return;
      }
      const rows = await getImportedLanBundleRecords(bundle.transfer_id, scope, getLocalDatabase);
      setAuthorized(true);
      setRecords(rows);
      setSelectedId(bundle.transfer_id);
    } catch {
      setNotice('No se pudo leer el paquete importado después de verificar el acceso.');
      setRecords([]);
      setSelectedId(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.headingRow}>
        <Text style={styles.heading}>Contenido importado por LAN</Text>
        <Pressable accessibilityRole="button" onPress={() => void reload()} disabled={loading || busy}>
          <Text style={styles.refresh}>Verificar</Text>
        </Pressable>
      </View>
      <Text style={styles.warning}>Contenido local recibido de otro dispositivo. No está publicado ni confirmado por el servidor.</Text>
      {loading ? <ActivityIndicator color="#AAB4C5" style={styles.loader} /> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {authorized && !loading && bundles.length === 0 ? (
        <Text style={styles.empty}>Todavía no hay paquetes importados para este espacio.</Text>
      ) : null}
      {authorized ? bundles.map(bundle => (
        <View key={bundle.transfer_id} style={styles.bundle}>
          <Text style={styles.bundleTitle}>Importación · {formatDate(bundle.imported_at)}</Text>
          <Text style={styles.meta}>{bundle.record_count} registros · {Object.entries(bundle.section_counts).map(([key, count]) => key + ': ' + count).join(' · ')}</Text>
          <Text style={styles.id}>ID: {bundle.transfer_id}</Text>
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void openBundle(bundle)} style={styles.open}>
            <Text style={styles.openText}>{selectedId === bundle.transfer_id ? 'Actualizar contenido' : 'Ver contenido local'}</Text>
          </Pressable>
        </View>
      )) : null}
      {busy ? <ActivityIndicator color="#FFFFFF" style={styles.loader} /> : null}
      {authorized && selectedId && records.length > 0 ? (
        <View style={styles.records}>
          <Text style={styles.recordsTitle}>Vista local · {records.length} registros cargados</Text>
          {records.slice(0, 50).map((record, index) => (
            <View key={record.transfer_id + ':' + record.section + ':' + record.row_index} style={styles.record}>
              <Text style={styles.section}>{record.section.toUpperCase()} · {record.record_id ?? 'Sin ID'}</Text>
              <Text style={styles.recordText}>{recordText(record)}</Text>
            </View>
          ))}
          {records.length > 50 ? <Text style={styles.meta}>Se muestran los primeros 50 registros de este paquete.</Text> : null}
        </View>
      ) : null}
      {authorized && selectedId && records.length === 0 ? (
        <Text style={styles.empty}>Este paquete no contiene registros para mostrar.</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 12, padding: 13, borderRadius: 12, backgroundColor: '#121923', borderWidth: 1, borderColor: '#6B5838' },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  heading: { color: '#F0D7A8', fontSize: 12, fontWeight: '800', flex: 1 },
  refresh: { color: '#A9C7FF', fontSize: 10, fontWeight: '700' },
  warning: { color: '#C6B38F', fontSize: 10, lineHeight: 15, marginTop: 6 },
  loader: { marginVertical: 9 },
  notice: { color: '#E8B4A8', fontSize: 10, lineHeight: 15, marginTop: 9 },
  empty: { color: '#98A5BA', fontSize: 10, marginTop: 9 },
  bundle: { marginTop: 9, padding: 10, borderRadius: 9, backgroundColor: '#202938' },
  bundleTitle: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  meta: { color: '#AAB4C5', fontSize: 9, lineHeight: 14, marginTop: 5 },
  id: { color: '#8792A5', fontSize: 8, marginTop: 4 },
  open: { alignSelf: 'flex-start', marginTop: 8, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 7, backgroundColor: '#3B4D3E' },
  openText: { color: '#E4F1E3', fontSize: 9, fontWeight: '800' },
  records: { marginTop: 10, padding: 9, borderRadius: 8, backgroundColor: '#0D141D' },
  recordsTitle: { color: '#F0D7A8', fontSize: 10, fontWeight: '800', marginBottom: 5 },
  record: { paddingVertical: 7, borderTopWidth: 1, borderTopColor: '#2C3543' },
  section: { color: '#9CB4D7', fontSize: 8, fontWeight: '800' },
  recordText: { color: '#D2D9E5', fontSize: 10, lineHeight: 15, marginTop: 3 },
});
