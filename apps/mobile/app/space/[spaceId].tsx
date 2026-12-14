import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { apiRequest } from '../../src/api/client';
import { env } from '../../src/config/env';
import { tokenStore } from '../../src/auth/token-store';
import { colors, radius, spacing, typography } from '../../src/theme/tokens';
import { EventInviteLinkManager } from '../../src/components/event-invite-link-manager';
import { LanBundleReview } from '../../src/components/lan-bundle-review';
import { LanImportedBundles } from '../../src/components/lan-imported-bundles';
import { LanTransferPanel } from '../../src/components/lan-transfer-panel';
import { LanLocalMedia } from '../../src/components/lan-local-media';
import { canContributeToAlbum } from '../../src/storage/album-contribution-policy';

type Album = {
  id: string;
  space_id: string;
  created_by: string;
  name: string;
  description: string | null;
  visibility: 'members' | 'admins';
  sort_mode: 'captured_at' | 'uploaded_at' | 'added_at';
  item_count: number;
  created_at: string;
};
type AlbumItem = {
  id: string;
  album_id: string;
  media_asset_id: string;
  caption: string | null;
  occurred_at: string;
  mime_type_detected: string;
  width: number | null;
  height: number | null;
  size_bytes: number;
  sort_at: string;
};
type Page = { items: AlbumItem[]; nextCursor: { createdAt: string; id: string } | null };
type UploadedMedia = { media_asset_id: string; asset_status: string; size_bytes: number; created_at: string };
type SpaceMembership = { id: string; type: 'EVENT' | 'CIRCLE' | 'COUPLE'; name: string; role: string; status: string };

function AlbumPhoto({ assetId, token }: { assetId: string; token: string }) {
  const [useOriginal, setUseOriginal] = useState(false);
  const path = useOriginal
    ? `/media/assets/${encodeURIComponent(assetId)}/content`
    : `/media/assets/${encodeURIComponent(assetId)}/variants/display/content`;
  return (
    <Image
      source={{ uri: `${env.apiUrl}${path}`, headers: { Authorization: `Bearer ${token}` } }}
      style={styles.albumPhoto}
      resizeMode="cover"
      onError={() => { if (!useOriginal) setUseOriginal(true); }}
    />
  );
}

export default function SpaceAlbumsScreen() {
  const params = useLocalSearchParams<{ spaceId: string }>();
  const router = useRouter();
  const spaceId = String(params.spaceId ?? '');
  const [space, setSpace] = useState<SpaceMembership | null>(null);
  const spaceName = space?.name ?? 'Espacio compartido';
  const role = space?.role ?? '';
  const spaceType = space?.type ?? '';
  const canManage = ['owner', 'admin', 'moderator'].includes(role);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [selected, setSelected] = useState<Album | null>(null);
  const [items, setItems] = useState<AlbumItem[]>([]);
  const [nextCursor, setNextCursor] = useState<Page['nextCursor']>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const selectedAlbumRef = useRef<Album | null>(null);
  const [loadingAlbumId, setLoadingAlbumId] = useState<string | null>(null);
  const loadingAlbumRef = useRef(false);
  const loadingAlbumPromiseRef = useRef<{ albumId: string; promise: Promise<void> } | null>(null);
  const albumLoadGenerationRef = useRef(0);
  const [approvedMedia, setApprovedMedia] = useState<UploadedMedia[]>([]);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [addingAssetId, setAddingAssetId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editVisibility, setEditVisibility] = useState<'members' | 'admins'>('members');
  const [editSortMode, setEditSortMode] = useState<'captured_at' | 'uploaded_at' | 'added_at'>('captured_at');
  const [updatingAlbum, setUpdatingAlbum] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editCaption, setEditCaption] = useState('');
  const [savingItem, setSavingItem] = useState(false);
  const [removingItemId, setRemovingItemId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'members' | 'admins'>('members');
  const [sortMode, setSortMode] = useState<'captured_at' | 'uploaded_at' | 'added_at'>('captured_at');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadSpace = useCallback(async () => {
    if (!spaceId) return;
    const result = await apiRequest<SpaceMembership>(`/spaces/${encodeURIComponent(spaceId)}`);
    setSpace(result);
  }, [spaceId]);

  const loadAlbums = useCallback(async () => {
    if (!spaceId) return;
    const result = await apiRequest<Album[]>(`/spaces/${encodeURIComponent(spaceId)}/albums`);
    setAlbums(result);
  }, [spaceId]);

  const loadApprovedMedia = useCallback(async () => {
    const [uploads, token] = await Promise.all([
      apiRequest<UploadedMedia[]>('/media/uploads?limit=100'),
      tokenStore.get(),
    ]);
    setApprovedMedia((uploads ?? []).filter(item => item.asset_status === 'ready'));
    setAccessToken(token);
  }, []);

  const loadItems = useCallback((album: Album): Promise<void> => {
    const inFlight = loadingAlbumPromiseRef.current;
    if (inFlight) {
      if (inFlight.albumId === album.id) return inFlight.promise;
      return inFlight.promise.catch(() => undefined).then(() => loadItems(album));
    }

    loadingAlbumRef.current = true;
    setLoadingAlbumId(album.id);
    const generation = ++albumLoadGenerationRef.current;
    const request = (async () => {
      try {
        const result = await apiRequest<Page>(
          `/spaces/${encodeURIComponent(spaceId)}/albums/${encodeURIComponent(album.id)}/items?limit=50`,
        );
        if (albumLoadGenerationRef.current !== generation) return;
        setItems(result.items ?? []);
        setNextCursor(result.nextCursor ?? null);
        selectedAlbumRef.current = album;
        setSelected(album);
        await loadApprovedMedia();
      } finally {
        if (albumLoadGenerationRef.current === generation) {
          loadingAlbumRef.current = false;
          setLoadingAlbumId(null);
        }
      }
    })();
    const tracked = request.finally(() => {
      if (loadingAlbumPromiseRef.current?.promise === tracked) {
        loadingAlbumPromiseRef.current = null;
      }
    });
    loadingAlbumPromiseRef.current = { albumId: album.id, promise: tracked };
    return tracked;
  }, [spaceId, loadApprovedMedia]);

  const loadMoreItems = async () => {
    const album = selectedAlbumRef.current;
    const cursor = nextCursor;
    if (!album || !cursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const query = new URLSearchParams({ limit: '50', cursor: cursor.createdAt, cursorId: cursor.id });
      const result = await apiRequest<Page>(
        `/spaces/${encodeURIComponent(spaceId)}/albums/${encodeURIComponent(album.id)}/items?${query.toString()}`,
      );
      // Ignore a late page response if the user has opened a different album.
      if (selectedAlbumRef.current?.id !== album.id) return;
      setItems(current => [...current, ...(result.items ?? []).filter(item => !current.some(existing => existing.id === item.id))]);
      setNextCursor(result.nextCursor ?? null);
    } catch (reason) {
      if (selectedAlbumRef.current?.id === album.id) {
        Alert.alert('No se pudieron cargar más fotos', reason instanceof Error ? reason.message : 'Inténtalo de nuevo.');
      }
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  };

  const addToAlbum = async (assetId: string) => {
    if (!selected || addingAssetId) return;
    setAddingAssetId(assetId);
    try {
      await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/albums/${encodeURIComponent(selected.id)}/items`, {
        method: 'POST',
        body: JSON.stringify({ mediaAssetId: assetId }),
      });
      await loadItems(selected);
      await loadAlbums();
      Alert.alert('Fotografía añadida', 'La fotografía aprobada ya forma parte del álbum.');
    } catch (reason) {
      Alert.alert('No se pudo añadir', reason instanceof Error ? reason.message : 'El servidor no autorizó esta fotografía.');
    } finally {
      setAddingAssetId(null);
    }
  };

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadSpace();
      await loadAlbums();
      const activeAlbum = selectedAlbumRef.current;
      if (activeAlbum) await loadItems(activeAlbum);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudieron cargar los álbumes.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [loadSpace, loadAlbums, loadItems]);

  useEffect(() => {
    void refresh();
    return () => {
      albumLoadGenerationRef.current += 1;
      loadingAlbumRef.current = false;
      loadingAlbumPromiseRef.current = null;
    };
  }, [refresh]);

  // Refresh the album itself when returning from capture. A photo may have
  // finished processing and been attached by the durable retry queue while
  // this screen was unfocused, so refreshing only the picker would leave the
  // shared album visibly stale until the user tapped "Actualizar".
  useFocusEffect(useCallback(() => {
    if (!selected) return;
    void Promise.all([loadItems(selected), loadAlbums()]).catch(reason => {
      setError(reason instanceof Error ? reason.message : 'No se pudo actualizar el álbum.');
    });
  }, [selected?.id, loadItems, loadAlbums]));

  const beginEditAlbum = () => {
    if (!selected) return;
    setEditName(selected.name);
    setEditDescription(selected.description ?? '');
    setEditVisibility(selected.visibility);
    setEditSortMode(selected.sort_mode);
    setShowEdit(true);
  };

  const updateAlbum = async () => {
    if (!selected || !canManage || updatingAlbum) return;
    const cleanName = editName.trim();
    if (!cleanName || cleanName.length > 120 || editDescription.length > 500) {
      Alert.alert('Revisa los datos', 'El nombre es obligatorio (máximo 120 caracteres) y la descripción admite hasta 500.');
      return;
    }
    setUpdatingAlbum(true);
    try {
      const updated = await apiRequest<Album>(`/spaces/${encodeURIComponent(spaceId)}/albums/${encodeURIComponent(selected.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: cleanName, description: editDescription.trim() || null, visibility: editVisibility, sortMode: editSortMode }),
      });
      const nextSelected = { ...selected, ...updated };
      selectedAlbumRef.current = nextSelected;
      setSelected(nextSelected);
      setShowEdit(false);
      await loadAlbums();
      Alert.alert('Álbum actualizado', 'Los cambios se guardaron correctamente.');
    } catch (reason) {
      Alert.alert('No se pudo actualizar', reason instanceof Error ? reason.message : 'Verifica tus permisos e inténtalo de nuevo.');
    } finally {
      setUpdatingAlbum(false);
    }
  };

  const beginEditItem = (item: AlbumItem) => {
    setEditingItemId(item.id);
    setEditCaption(item.caption ?? '');
  };

  const saveItemCaption = async (item: AlbumItem) => {
    if (!selected || savingItem || editCaption.length > 500) return;
    setSavingItem(true);
    try {
      const updated = await apiRequest<AlbumItem>(`/spaces/${encodeURIComponent(spaceId)}/albums/${encodeURIComponent(selected.id)}/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ caption: editCaption.trim() || null }),
      });
      setItems(current => current.map(entry => entry.id === item.id ? { ...entry, ...updated } : entry));
      setEditingItemId(null);
      Alert.alert('Descripción actualizada', 'El texto de la fotografía se guardó.');
    } catch (reason) {
      Alert.alert('No se pudo guardar', reason instanceof Error ? reason.message : 'Verifica tus permisos e inténtalo de nuevo.');
    } finally {
      setSavingItem(false);
    }
  };

  const removeItem = (item: AlbumItem) => {
    if (!selected || removingItemId) return;
    Alert.alert('Quitar fotografía del álbum', 'Se quitará de este álbum, pero el archivo original no se eliminará de tu biblioteca.', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Quitar', style: 'destructive', onPress: () => {
        void (async () => {
          setRemovingItemId(item.id);
          try {
            await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/albums/${encodeURIComponent(selected.id)}/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
            setItems(current => current.filter(entry => entry.id !== item.id));
            await loadAlbums();
            Alert.alert('Fotografía retirada', 'El archivo original permanece intacto.');
          } catch (reason) {
            Alert.alert('No se pudo retirar', reason instanceof Error ? reason.message : 'Verifica tus permisos e inténtalo de nuevo.');
          } finally {
            setRemovingItemId(null);
          }
        })();
      }},
    ]);
  };

  const createAlbum = async () => {
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 120 || description.length > 500) {
      Alert.alert('Revisa los datos', 'El nombre es obligatorio (máximo 120 caracteres) y la descripción admite hasta 500.');
      return;
    }
    if (saving) return;
    setSaving(true);
    try {
      await apiRequest<Album>(`/spaces/${encodeURIComponent(spaceId)}/albums`, {
        method: 'POST',
        body: JSON.stringify({
          name: cleanName,
          description: description.trim() || null,
          visibility,
          sortMode,
        }),
      });
      setName('');
      setDescription('');
      setShowCreate(false);
      await loadAlbums();
      Alert.alert('Álbum creado', 'El álbum ya está disponible para los miembros autorizados del espacio.');
    } catch (reason) {
      Alert.alert('No se pudo crear el álbum', reason instanceof Error ? reason.message : 'Verifica tus permisos e inténtalo de nuevo.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScrollView style={styles.safe} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Pressable onPress={() => { if (selected) { albumLoadGenerationRef.current += 1; loadingAlbumRef.current = false; loadingAlbumPromiseRef.current = null; selectedAlbumRef.current = null; setLoadingAlbumId(null); setSelected(null); setItems([]); setNextCursor(null); } else router.back(); }} style={styles.back}>
        <Text style={styles.backText}>‹  {selected ? 'Álbumes' : 'Volver'}</Text>
      </Pressable>
      <Text style={styles.eyebrow}>MOMENTIA / {spaceType || 'ESPACIO'}</Text>
      <Text style={styles.title}>{selected ? selected.name : spaceName}</Text>
      <Text style={styles.subtitle}>{selected ? 'Contenido autorizado de este álbum compartido.' : 'Álbumes colaborativos del espacio. Solo los miembros activos pueden acceder.'}</Text>

      {!selected && spaceType === 'EVENT' && canManage ? <EventInviteLinkManager spaceId={spaceId} /> : null}
      {!selected && spaceType === 'COUPLE' ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push({ pathname: '/couple-journal/[spaceId]', params: { spaceId, name: spaceName } })}
          style={styles.albumsButton}
        >
          <Text style={styles.albumsButtonText}>Abrir diario privado cifrado  ›</Text>
        </Pressable>
      ) : null}

      {loading ? <ActivityIndicator color={colors.accent} style={styles.loader} /> : null}
      {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}

      {!selected ? <>
        <View style={styles.toolbar}>
          <Text style={styles.count}>{albums.length} {albums.length === 1 ? 'álbum' : 'álbumes'}</Text>
          <Pressable onPress={() => void refresh()} style={styles.refresh}><Text style={styles.refreshText}>{refreshing ? 'Actualizando…' : 'Actualizar'}</Text></Pressable>
        </View>
        {albums.map(album => (
          <Pressable key={album.id} disabled={loadingAlbumId !== null} accessibilityRole="button" accessibilityLabel={loadingAlbumId === album.id ? `Abriendo álbum ${album.name}` : `Abrir álbum ${album.name}`} onPress={() => void loadItems(album)} style={[styles.albumCard, loadingAlbumId !== null && styles.disabled]}>
            <View style={styles.albumHeader}>
              <Text style={styles.albumName}>{album.name}</Text>
              <Text style={styles.itemCount}>{album.item_count} fotos</Text>
            </View>
            {!!album.description ? <Text style={styles.description}>{album.description}</Text> : null}
            <Text style={styles.meta}>{album.visibility === 'admins' ? 'Solo administradores' : 'Todos los miembros'} · Orden: {album.sort_mode === 'captured_at' ? 'captura' : album.sort_mode === 'uploaded_at' ? 'subida' : 'añadido'}</Text>
            <Text style={styles.openText}>{loadingAlbumId === album.id ? 'Abriendo álbum…' : 'Abrir álbum  ›'}</Text>
          </Pressable>
        ))}
        {!loading && albums.length === 0 ? <View style={styles.empty}><Text style={styles.emptyTitle}>Aún no hay álbumes</Text><Text style={styles.description}>Crea el primer álbum para organizar los recuerdos del grupo.</Text></View> : null}
        {(spaceType === 'EVENT' || spaceType === 'CIRCLE') ? <>
          <LanLocalMedia scope={{ type: spaceType, id: spaceId }} />
          <LanBundleReview scope={{ type: spaceType, id: spaceId }} spaceName={spaceName} />
          <LanImportedBundles scope={{ type: spaceType, id: spaceId }} />
          <LanTransferPanel scope={{ type: spaceType, id: spaceId }} title={spaceName} />
        </> : null}

        {canManage ? (
          <Pressable onPress={() => setShowCreate(value => !value)} style={styles.createToggle}>
            <Text style={styles.createToggleText}>{showCreate ? 'Cancelar' : '＋ Crear álbum'}</Text>
          </Pressable>
        ) : null}

        {showCreate ? <View style={styles.form}>
          <Text style={styles.formTitle}>Nuevo álbum</Text>
          <Text style={styles.label}>NOMBRE</Text>
          <TextInput value={name} onChangeText={setName} maxLength={120} editable={!saving} placeholder="Ej. Los mejores momentos" placeholderTextColor={colors.textSubtle} style={styles.input} />
          <Text style={[styles.label, styles.fieldGap]}>DESCRIPCIÓN (OPCIONAL)</Text>
          <TextInput value={description} onChangeText={setDescription} maxLength={500} multiline editable={!saving} placeholder="Describe qué recuerdos van aquí..." placeholderTextColor={colors.textSubtle} style={[styles.input, styles.textArea]} />
          <Text style={[styles.label, styles.fieldGap]}>QUIÉN PUEDE VERLO</Text>
          <View style={styles.chips}>
            <Pressable onPress={() => setVisibility('members')} style={[styles.chip, visibility === 'members' && styles.chipSelected]}><Text style={styles.chipText}>Miembros</Text></Pressable>
            <Pressable onPress={() => setVisibility('admins')} style={[styles.chip, visibility === 'admins' && styles.chipSelected]}><Text style={styles.chipText}>Administradores</Text></Pressable>
          </View>
          <Text style={[styles.label, styles.fieldGap]}>ORDEN DE LAS FOTOS</Text>
          <View style={styles.chips}>
            {(['captured_at', 'uploaded_at', 'added_at'] as const).map(value => (
              <Pressable key={value} onPress={() => setSortMode(value)} style={[styles.chip, sortMode === value && styles.chipSelected]}>
                <Text style={styles.chipText}>{value === 'captured_at' ? 'Captura' : value === 'uploaded_at' ? 'Subida' : 'Añadido'}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable disabled={saving} onPress={() => void createAlbum()} style={[styles.submit, saving && styles.disabled]}>
            {saving ? <ActivityIndicator color={colors.accentText} /> : <Text style={styles.submitText}>Guardar álbum</Text>}
          </Pressable>
        </View> : null}
      </> : <>
        <View style={styles.toolbar}>
          <Text style={styles.count}>{items.length} elementos</Text>
          <Pressable onPress={() => void loadItems(selected)} style={styles.refresh}><Text style={styles.refreshText}>Actualizar</Text></Pressable>
        </View>
        {canManage ? <Pressable onPress={showEdit ? () => setShowEdit(false) : beginEditAlbum} style={styles.createToggle}>
          <Text style={styles.createToggleText}>{showEdit ? 'Cerrar edición' : 'Editar álbum'}</Text>
        </Pressable> : null}
        {showEdit ? <View style={styles.form}>
          <Text style={styles.formTitle}>Editar álbum</Text>
          <Text style={styles.label}>NOMBRE</Text>
          <TextInput value={editName} onChangeText={setEditName} maxLength={120} editable={!updatingAlbum} style={styles.input} />
          <Text style={[styles.label, styles.fieldGap]}>DESCRIPCIÓN</Text>
          <TextInput value={editDescription} onChangeText={setEditDescription} maxLength={500} multiline editable={!updatingAlbum} style={[styles.input, styles.textArea]} />
          <Text style={[styles.label, styles.fieldGap]}>VISIBILIDAD</Text>
          <View style={styles.chips}>
            <Pressable onPress={() => setEditVisibility('members')} style={[styles.chip, editVisibility === 'members' && styles.chipSelected]}><Text style={styles.chipText}>Miembros</Text></Pressable>
            <Pressable onPress={() => setEditVisibility('admins')} style={[styles.chip, editVisibility === 'admins' && styles.chipSelected]}><Text style={styles.chipText}>Administradores</Text></Pressable>
          </View>
          <Text style={[styles.label, styles.fieldGap]}>ORDEN DE FOTOS</Text>
          <View style={styles.chips}>
            {(['captured_at', 'uploaded_at', 'added_at'] as const).map(value => (
              <Pressable key={value} onPress={() => setEditSortMode(value)} style={[styles.chip, editSortMode === value && styles.chipSelected]}>
                <Text style={styles.chipText}>{value === 'captured_at' ? 'Captura' : value === 'uploaded_at' ? 'Subida' : 'Añadido'}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable disabled={updatingAlbum} onPress={() => void updateAlbum()} style={[styles.submit, updatingAlbum && styles.disabled]}>
            {updatingAlbum ? <ActivityIndicator color={colors.accentText} /> : <Text style={styles.submitText}>Guardar cambios</Text>}
          </Pressable>
        </View> : null}
        {items.map(item => (
          <View key={item.id} style={styles.itemCard}>
            {accessToken ? <AlbumPhoto assetId={item.media_asset_id} token={accessToken} /> : null}
            {editingItemId === item.id ? <>
              <Text style={styles.label}>DESCRIPCIÓN DE LA FOTO</Text>
              <TextInput value={editCaption} onChangeText={setEditCaption} maxLength={500} multiline editable={!savingItem} placeholder="Añade un texto..." placeholderTextColor={colors.textSubtle} style={[styles.input, styles.textArea]} />
              <View style={styles.itemActions}>
                <Pressable disabled={savingItem} onPress={() => setEditingItemId(null)} style={styles.chip}><Text style={styles.chipText}>Cancelar</Text></Pressable>
                <Pressable disabled={savingItem} onPress={() => void saveItemCaption(item)} style={[styles.addButton, savingItem && styles.disabled]}>{savingItem ? <ActivityIndicator color={colors.accentText} /> : <Text style={styles.addButtonText}>Guardar</Text>}</Pressable>
              </View>
            </> : <Text style={styles.itemName}>{item.caption || 'Fotografía compartida'}</Text>}
            <Text style={styles.meta}>{new Date(item.sort_at).toLocaleString()} · {item.width ?? '?'} × {item.height ?? '?'} · {Math.round(item.size_bytes / 1024)} KB</Text>
            {canManage ? <View style={styles.itemActions}>
              <Pressable disabled={savingItem || !!removingItemId} onPress={() => beginEditItem(item)} style={styles.chip}><Text style={styles.chipText}>Editar texto</Text></Pressable>
              <Pressable disabled={!!removingItemId || savingItem} onPress={() => removeItem(item)} style={[styles.chip, (removingItemId === item.id) && styles.disabled]}><Text style={styles.chipText}>{removingItemId === item.id ? 'Retirando…' : 'Quitar del álbum'}</Text></Pressable>
            </View> : null}
          </View>
        ))}
        {nextCursor ? <Pressable disabled={loadingMore} onPress={() => void loadMoreItems()} style={[styles.createToggle, loadingMore && styles.disabled]}>
          {loadingMore ? <ActivityIndicator color={colors.accentText} /> : <Text style={styles.createToggleText}>Cargar más fotografías</Text>}
        </Pressable> : null}
        {canContributeToAlbum(role, selected.visibility) ? <View style={styles.pickerSection}>
          <Text style={styles.pickerTitle}>Añadir una fotografía aprobada</Text>
          <Text style={styles.description}>Solo aparecen archivos que terminaron la revisión y están listos para compartir.</Text>
          <Pressable onPress={() => router.push({ pathname: '/capture', params: { spaceId, albumId: selected.id } })} style={styles.createToggle}>
            <Text style={styles.createToggleText}>＋ Capturar o elegir más fotografías</Text>
          </Pressable>
          {approvedMedia.filter(media => !items.some(item => item.media_asset_id === media.media_asset_id)).map(media => (
            <View key={media.media_asset_id} style={styles.mediaRow}>
              <View style={styles.mediaInfo}>
                <Text style={styles.itemName}>Fotografía lista</Text>
                <Text style={styles.meta}>{Math.round(media.size_bytes / 1024)} KB · {new Date(media.created_at).toLocaleDateString()}</Text>
              </View>
              <Pressable disabled={!!addingAssetId} onPress={() => void addToAlbum(media.media_asset_id)} style={[styles.addButton, !!addingAssetId && styles.disabled]}>
                {addingAssetId === media.media_asset_id ? <ActivityIndicator color={colors.accentText} /> : <Text style={styles.addButtonText}>Añadir</Text>}
              </Pressable>
            </View>
          ))}
          {approvedMedia.filter(media => !items.some(item => item.media_asset_id === media.media_asset_id)).length === 0 ? <Text style={styles.meta}>No tienes fotografías aprobadas pendientes de añadir.</Text> : null}
        </View> : null}
        {items.length === 0 ? <View style={styles.empty}><Text style={styles.emptyTitle}>Este álbum está vacío</Text><Text style={styles.description}>Las fotografías aparecerán aquí cuando hayan terminado la revisión de seguridad y estén disponibles para compartir.</Text></View> : null}
        <LanLocalMedia scope={{ type: 'ALBUM', id: selected.id }} />
        <LanBundleReview scope={{ type: 'ALBUM', id: selected.id }} spaceName={selected.name} />
        <LanImportedBundles scope={{ type: 'ALBUM', id: selected.id }} />
        <LanTransferPanel scope={{ type: 'ALBUM', id: selected.id }} title={selected.name} />
        <Text style={styles.note}>Las imágenes en cuarentena no se pueden añadir. El servidor solo acepta archivos aprobados y listos, y vuelve a comprobar tu membresía antes de mostrar el contenido.</Text>
      </>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { flexGrow: 1, padding: 22, paddingTop: 28, paddingBottom: 40 },
  back: { paddingVertical: 8, marginBottom: 26 },
  backText: { color: colors.accent, fontSize: 13, fontWeight: '700' },
  eyebrow: { ...typography.eyebrow, color: colors.textMuted },
  title: { ...typography.screenTitle, color: colors.text, marginTop: 10 },
  subtitle: { ...typography.body, color: colors.textSecondary, marginTop: 8 },
  loader: { marginTop: 28 },
  error: { color: colors.danger, fontSize: 12, marginTop: 18 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 24, marginBottom: 12 },
  count: { color: colors.textMuted, fontSize: 12, fontWeight: '700' },
  refresh: { backgroundColor: colors.surfaceElevated, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 13 },
  refreshText: { color: colors.text, fontSize: 11, fontWeight: '700' },
  albumCard: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, padding: spacing.lg, marginTop: 10 },
  albumHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  albumName: { color: colors.text, fontSize: 16, fontWeight: '800', flex: 1 },
  itemCount: { color: colors.accent, fontSize: 11, fontWeight: '800' },
  description: { color: colors.textSecondary, fontSize: 12, lineHeight: 18, marginTop: 8 },
  meta: { color: colors.textMuted, fontSize: 10, marginTop: 9 },
  openText: { color: colors.accent, fontSize: 11, fontWeight: '800', marginTop: 13 },
  albumsButton: { minHeight: 48, backgroundColor: colors.surfaceElevated, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', marginTop: 16, paddingHorizontal: 14 },
  albumsButtonText: { color: colors.accent, fontSize: 12, fontWeight: '800' },
  empty: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, padding: 22, marginTop: 12 },
  emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '800' },
  createToggle: { minHeight: 50, backgroundColor: colors.accent, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', marginTop: 20 },
  createToggleText: { color: colors.accentText, fontSize: 13, fontWeight: '800' },
  form: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, padding: spacing.lg, marginTop: 14 },
  formTitle: { color: colors.text, fontSize: 16, fontWeight: '800', marginBottom: 20 },
  label: { color: colors.textMuted, fontSize: 10, fontWeight: '800', letterSpacing: 1.3, marginBottom: 8 },
  input: { minHeight: 50, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 13, color: colors.text, backgroundColor: colors.background, fontSize: 13 },
  textArea: { minHeight: 90, paddingTop: 12 },
  fieldGap: { marginTop: 18 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.pill, paddingHorizontal: 13, paddingVertical: 10, backgroundColor: colors.background },
  chipSelected: { borderColor: colors.accent, backgroundColor: colors.surfaceElevated },
  chipText: { color: colors.text, fontSize: 11, fontWeight: '700' },
  submit: { minHeight: 50, backgroundColor: colors.accent, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', marginTop: 22 },
  submitText: { color: colors.accentText, fontSize: 13, fontWeight: '800' },
  disabled: { opacity: 0.65 },
  itemCard: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md, padding: spacing.md, marginTop: 9 },
  albumPhoto: { width: '100%', aspectRatio: 4 / 3, borderRadius: radius.sm, backgroundColor: colors.surfaceElevated, marginBottom: 10 },
  pickerSection: { marginTop: 22, padding: spacing.md, backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md },
  pickerTitle: { color: colors.text, fontSize: 14, fontWeight: '800' },
  mediaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  mediaInfo: { flex: 1 },
  addButton: { backgroundColor: colors.accent, paddingHorizontal: 15, paddingVertical: 10, borderRadius: radius.md, minWidth: 78, alignItems: 'center' },
  addButtonText: { color: colors.accentText, fontSize: 11, fontWeight: '800' },
  itemName: { color: colors.text, fontSize: 13, fontWeight: '700' },
  itemActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 12 },
  assetId: { color: colors.textSubtle, fontSize: 9, marginTop: 6 },
  note: { color: colors.textSubtle, fontSize: 11, lineHeight: 17, marginTop: 18 },
});
