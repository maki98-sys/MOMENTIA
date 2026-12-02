import { useCallback, useEffect, useState } from 'react';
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

export function LanBundleReview({ scope, spaceName }: Props) {
  const [items, setItems] = useState<LanBundleInboxRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await listStagedLanBundles(scope));
    } catch {
      Alert.alert('Bandeja LAN', 'No se pudo consultar la bandeja local.');
    } finally {
      setLoading(false);
    }
  }, [scope.type, scope.id]);

  useEffect(() => { void reload(); }, [reload]);

  const importItem = async (item: LanBundleInboxRecord) => {
    setBusyId(item.transfer_id);
    try {
      // A fresh server snapshot is required; an old offline cache is not proof of membership.
      await refreshAuthorizedSnapshot();
      const authorizedSpaces = await getCachedSyncSection<SpaceRecord>('spaces');
      const stillAuthorized = authorizedSpaces.some(space =>
        space.id === scope.id && space.type === scope.type && space.status === 'active',
      );
      if (!stillAuthorized) {
        throw new Error('El servidor no confirma una membresía activa para este espacio. El paquete permanece pendiente.');
      }
      const result = await importStagedLanBundle(
        item.transfer_id,
        scope,
        getLocalDatabase,
      );
      Alert.alert(
        result.state === 'IMPORTED' ? 'Paquete importado' : 'Paquete ya importado',
        result.state === 'IMPORTED'
          ? `Se guardaron ${result.recordCount} registros en el almacenamiento local separado de Momentia. No se publicaron ni se sincronizaron con el servidor.`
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
      <Text style={styles.caption}>Solo se muestran paquetes de este espacio. La importación exige confirmar nuevamente el acceso con el servidor.</Text>
      {loading ? <ActivityIndicator color="#AAB4C5" style={styles.loader} /> : null}
      {!loading && items.length === 0 ? <Text style={styles.empty}>No hay paquetes pendientes para este espacio.</Text> : null}
      {items.map(item => (
        <View key={item.transfer_id} style={styles.item}>
          <Text style={styles.itemTitle}>Paquete de {spaceName}</Text>
          <Text style={styles.meta}>{formatReceivedAt(item.received_at)} · {(item.byte_length / 1024).toFixed(1)} KB</Text>
          <Text style={styles.id}>ID: {item.transfer_id}</Text>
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
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  primary: { backgroundColor: '#345B91', borderRadius: 8, paddingHorizontal: 11, paddingVertical: 9 },
  primaryText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  secondary: { backgroundColor: '#343D4C', borderRadius: 8, paddingHorizontal: 11, paddingVertical: 9 },
  secondaryText: { color: '#E7ECF4', fontSize: 10, fontWeight: '700' },
});
