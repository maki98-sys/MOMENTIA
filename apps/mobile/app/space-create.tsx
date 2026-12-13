import { useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiRequest } from '../src/api/client';
import { router, useLocalSearchParams } from 'expo-router';
import { colors, radius, spacing, typography } from '../src/theme/tokens';
import { enqueueSyncOperation, listSyncOperations, syncPendingOperations } from '../src/storage/offline-queue';
import { refreshAuthorizedSnapshot } from '../src/storage/sync-pull';
import { validateEventDateRange } from '../src/storage/event-dates';

type SpaceType = 'EVENT' | 'COUPLE' | 'CIRCLE';
type Visibility = 'private' | 'unlisted' | 'public';

export default function CreateSpaceScreen() {
  const params = useLocalSearchParams<{ type?: string }>();
  const type: SpaceType = params.type === 'COUPLE' ? 'COUPLE' : params.type === 'CIRCLE' ? 'CIRCLE' : 'EVENT';
  const isEvent = type === 'EVENT';
  const isCouple = type === 'COUPLE';
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [partnerUserId, setPartnerUserId] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('private');
  const [joinPolicy, setJoinPolicy] = useState<'invite' | 'approval'>('invite');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [busy, setBusy] = useState(false);

  const create = async () => {
    const cleanName = name.trim();
    if (!cleanName || cleanName.length > 120) {
      Alert.alert('Revisa el nombre', 'El nombre debe tener entre 1 y 120 caracteres.');
      return;
    }
    if (isCouple && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(partnerUserId.trim())) {
      Alert.alert('Cuenta de tu pareja', 'Ingresa el identificador de cuenta válido de la otra persona para crear el espacio privado.');
      return;
    }
    if (!isEvent && !isCouple && description.length > 500) {
      Alert.alert('Descripción demasiado larga', 'Usa hasta 500 caracteres.');
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      if (isCouple) {
        await apiRequest('/spaces/couple-invitations', {
          method: 'POST',
          body: JSON.stringify({ inviteeUserId: partnerUserId.trim(), name: cleanName }),
        });
        await Share.share({
          title: 'Invitación de Momentia',
          message: `Te invitaron a compartir el espacio privado «${cleanName}» en Momentia. Abre Eventos > Invitaciones en pareja para revisar y aceptar la invitación.`,
        });
        Alert.alert('Invitación creada', 'La invitación se envió a la cuenta indicada. El espacio se activará cuando la otra persona la acepte.');
        return;
      }
      const eventDates = isEvent ? validateEventDateRange(startsAt, endsAt) : null;
      const payload: Record<string, unknown> = {
        type,
        name: cleanName,
        visibility: type === 'CIRCLE' ? 'private' : visibility,
        ...(isEvent
          ? {
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
              startsAt: eventDates?.startsAt ?? null,
              endsAt: eventDates?.endsAt ?? null,
            }
          : { description: description.trim() || null, joinPolicy: 'invite' }),
      };

      const operationId = await enqueueSyncOperation({
        entityId: `local-space-${Date.now()}`,
        type: 'space.create',
        payload,
      });
      try { await syncPendingOperations(); } catch { /* preserve the queued operation */ }
      const operations = await listSyncOperations(100);
      const operation = operations.find(item => item.operation_id === operationId);
      if (operation?.state === 'FAILED_PERMANENT') {
        throw new Error(operation.last_error || 'El servidor no pudo crear el espacio.');
      }
      if (operation?.state === 'SYNCED') {
        try { await refreshAuthorizedSnapshot(); } catch { /* server creation is already committed */ }
        Alert.alert(isEvent ? 'Evento creado' : isCouple ? 'Espacio en pareja creado' : 'Círculo creado', 'Ya puedes encontrarlo en tu lista.', [
          { text: 'Continuar', onPress: () => router.replace('/(tabs)/events') },
        ]);
      } else {
        Alert.alert('Guardado para sincronizar', 'El espacio quedó en la cola local y se creará cuando vuelva la conexión.', [
          { text: 'Entendido', onPress: () => router.replace('/(tabs)/events') },
        ]);
      }
    } catch (error) {
      Alert.alert('No se pudo crear', error instanceof Error ? error.message : 'Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Pressable onPress={() => router.back()} style={styles.back}><Text style={styles.backText}>‹  Volver</Text></Pressable>
        <Text style={styles.eyebrow}>{isEvent ? 'MOMENTIA / EVENTOS' : isCouple ? 'MOMENTIA / EN PAREJA' : 'MOMENTIA / CÍRCULOS'}</Text>
        <Text style={styles.title}>{isEvent ? 'Crea un evento social' : isCouple ? 'Crea un espacio en pareja' : 'Crea tu círculo privado'}</Text>
        <Text style={styles.subtitle}>{isEvent ? 'Invita a las personas y reúnan sus recuerdos en un solo lugar.' : isCouple ? 'Un diario privado para compartir recuerdos entre dos personas.' : 'Un espacio privado para compartir con tu gente.'}</Text>

        <>
          <Text style={styles.label}>NOMBRE DEL ESPACIO</Text>
          <TextInput value={name} onChangeText={setName} maxLength={120} editable={!busy} placeholder={isEvent ? 'Ej. Cumpleaños, viaje, boda...' : isCouple ? 'Ej. Nuestro diario' : 'Ej. Familia, amigos...'} placeholderTextColor={colors.textSubtle} style={styles.input} />
        </>

        {isEvent ? <>
          <Text style={[styles.label, styles.fieldGap]}>INICIO (OPCIONAL)</Text>
          <TextInput value={startsAt} onChangeText={setStartsAt} editable={!busy} placeholder="2026-12-31 18:00" placeholderTextColor={colors.textSubtle} style={styles.input} />
          <Text style={[styles.label, styles.fieldGap]}>FINALIZACIÓN (OPCIONAL)</Text>
          <TextInput value={endsAt} onChangeText={setEndsAt} editable={!busy} placeholder="2026-12-31 23:00" placeholderTextColor={colors.textSubtle} style={styles.input} />
          <Text style={styles.helper}>La hora se interpreta en la zona horaria de este dispositivo.</Text>
        </> : isCouple ? <>
          <Text style={[styles.label, styles.fieldGap]}>IDENTIFICADOR DE CUENTA DE TU PAREJA</Text>
          <TextInput value={partnerUserId} onChangeText={setPartnerUserId} autoCapitalize="none" editable={!busy} placeholder="UUID de la cuenta invitada" placeholderTextColor={colors.textSubtle} style={styles.input} />
          <Text style={styles.helper}>La invitación solo puede aceptarla esa cuenta. El espacio privado se crea después de su consentimiento.</Text>
        </> : <>
          <Text style={[styles.label, styles.fieldGap]}>DESCRIPCIÓN</Text>
          <TextInput value={description} onChangeText={setDescription} maxLength={500} multiline textAlignVertical="top" editable={!busy} placeholder="¿De qué trata este círculo?" placeholderTextColor={colors.textSubtle} style={[styles.input, styles.textArea]} />
          <Text style={styles.label}>FORMA DE INGRESO</Text>
          <View style={styles.chips}>
            <Pressable onPress={() => setJoinPolicy('invite')} style={[styles.chip, joinPolicy === 'invite' && styles.chipSelected]}><Text style={[styles.chipText, joinPolicy === 'invite' && styles.chipTextSelected]}>Solo invitación</Text></Pressable>
            <Pressable onPress={() => setJoinPolicy('approval')} style={[styles.chip, joinPolicy === 'approval' && styles.chipSelected]}><Text style={[styles.chipText, joinPolicy === 'approval' && styles.chipTextSelected]}>Con aprobación</Text></Pressable>
          </View>
        </>}

        {isEvent ? <>
          <Text style={[styles.label, styles.fieldGap]}>VISIBILIDAD</Text>
          <View style={styles.chips}>
            {(['private', 'unlisted', 'public'] as Visibility[]).map(value => (
              <Pressable key={value} onPress={() => setVisibility(value)} style={[styles.chip, visibility === value && styles.chipSelected]}>
                <Text style={[styles.chipText, visibility === value && styles.chipTextSelected]}>{value === 'private' ? 'Privado' : value === 'unlisted' ? 'Por enlace' : 'Público'}</Text>
              </Pressable>
            ))}
          </View>
        </> : isCouple ? null : <Text style={[styles.helper, styles.fieldGap]}>Este círculo será privado y solo permitirá el ingreso mediante invitación.</Text>}

        <Text style={styles.note}>La creación se valida con tu cuenta y el límite de espacios de tu plan. Si no hay internet, se conserva la solicitud en el dispositivo.</Text>
        <Pressable disabled={busy} onPress={() => void create()} style={[styles.submit, busy && styles.disabled]}>
          {busy ? <ActivityIndicator color={colors.accentText} /> : <Text style={styles.submitText}>{isEvent ? 'Crear evento' : isCouple ? 'Crear espacio en pareja' : 'Crear círculo'}</Text>}
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { flexGrow: 1, padding: 22, paddingTop: 30, paddingBottom: 38 },
  back: { paddingVertical: 8, marginBottom: 28 },
  backText: { color: colors.accent, fontSize: 13, fontWeight: '700' },
  eyebrow: { ...typography.eyebrow, color: colors.textMuted },
  title: { ...typography.screenTitle, color: colors.text, marginTop: 10 },
  subtitle: { ...typography.body, color: colors.textSecondary, marginTop: 8, marginBottom: 28 },
  label: { color: colors.textMuted, fontSize: 10, fontWeight: '800', letterSpacing: 1.4, marginBottom: 9 },
  input: { minHeight: 52, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 14, color: colors.text, backgroundColor: colors.surface, fontSize: 14 },
  fieldGap: { marginTop: 20 },
  helper: { color: colors.textSubtle, fontSize: 10, marginTop: 7 },
  textArea: { minHeight: 100, paddingTop: 12, marginBottom: 20 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6 },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: colors.surface },
  chipSelected: { borderColor: colors.accent, backgroundColor: colors.surfaceElevated },
  chipText: { color: colors.textSecondary, fontSize: 11, fontWeight: '700' },
  chipTextSelected: { color: colors.text },
  note: { color: colors.textSubtle, fontSize: 11, lineHeight: 17, marginTop: 28 },
  submit: { minHeight: 54, borderRadius: radius.md, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', marginTop: 18 },
  submitText: { color: colors.accentText, fontSize: 14, fontWeight: '800' },
  disabled: { opacity: 0.7 },
});
