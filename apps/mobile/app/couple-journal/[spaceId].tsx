import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { getRandomBytesAsync, randomUUID } from 'expo-crypto';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { ApiError, apiRequest } from '../../src/api/client';
import { cancelSyncOperation, enqueueSyncOperation, listSyncOperations, syncPendingOperations } from '../../src/storage/offline-queue';
import { getCachedSyncSection } from '../../src/storage/sync-pull';
import { cacheEncryptedJournalEntries, deleteCachedEncryptedJournalEntry, getCachedEncryptedJournalEntries } from '../../src/couple-journal/journal-cache';
import {
  createJournalKeyEnvelope, decryptJournalEntry, encryptJournalEntry, openJournalKeyEnvelope,
  type JournalKeyEnvelope,
} from '../../src/couple-journal/crypto';
import {
  clearJournalVerifiedState, createJournalDeviceIdentity, deleteJournalContentKey, loadJournalContentKey, loadJournalDevicePrivateKey,
  loadJournalVerifiedState, saveJournalContentKey, saveJournalVerifiedState,
} from '../../src/couple-journal/device-identity';

type Device = { device_id: string; user_id: string; public_key: string; has_envelope: boolean; created_at?: string; last_seen_at?: string | null };
type KeyStatus = { currentKeyVersion: number | null; keyOwnerUserId: string | null; envelopeCount: number; legacyKeyVersion: number | null; keyFingerprint?: string | null };
type ApiEnvelope = {
  key_version: number; key_owner_user_id: string; algorithm: JournalKeyEnvelope['algorithm'];
  encrypted_key: string; nonce: string; key_fingerprint?: string | null;
};
type ApiEntry = {
  id: string; author_id: string; ciphertext: string; nonce: string;
  encryption_version: number; key_version: number; created_at: string; updated_at: string;
};
type Entry = ApiEntry & { plaintext: string | null; pending?: boolean };
type Account = { id: string };

function toBase64Url(value: string): string {
  return value.replace(/=/g, '').replaceAll('+', '-').replaceAll('/', '_');
}
function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export default function CoupleJournalScreen() {
  const params = useLocalSearchParams<{ spaceId: string; name?: string }>();
  const spaceId = String(params.spaceId ?? '');
  const spaceName = String(params.name ?? 'Nuestro espacio');
  const [userId, setUserId] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [devices, setDevices] = useState<Device[]>([]);
  const [keyVersion, setKeyVersion] = useState<number | null>(null);
  const [safetyNumber, setSafetyNumber] = useState('');
  const [currentUserVerified, setCurrentUserVerified] = useState(false);
  const [bothVerified, setBothVerified] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [statusText, setStatusText] = useState('Preparando el espacio privado…');

  const load = useCallback(async () => {
    if (!spaceId) return;
    setLoading(true); setError(''); setDevices([]);
    try {
      const account = await apiRequest<Account>('/me');
      setUserId(account.id);
      const identity = await createJournalDeviceIdentity(spaceId, account.id);
      setDeviceId(identity.deviceId);
      await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-keys`, {
        method: 'PUT', body: JSON.stringify(identity),
      });
      const status = await apiRequest<KeyStatus>(`/spaces/${encodeURIComponent(spaceId)}/couple-journal/key-status`);
      if (status.currentKeyVersion === null && status.legacyKeyVersion !== null) {
        setStatusText('Este espacio conserva sobres de cifrado de una versión anterior. No se generará una clave nueva para evitar perder el acceso a recuerdos existentes.');
        setEntries([]); setKeyVersion(null); setSafetyNumber(''); return;
      }
      const activeVersion = status.currentKeyVersion ?? 1;
      const devicesResult = await apiRequest<{ devices: Device[] }>(
        `/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-keys?keyVersion=${activeVersion}`,
      );
      setDevices(devicesResult.devices);
      const ownEnvelopeResult = await apiRequest<{ envelope: ApiEnvelope | null }>(
        `/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-key-envelope/${encodeURIComponent(identity.deviceId)}`,
      );
      const registeredSelf = devicesResult.devices.find(device =>
        device.device_id === identity.deviceId && device.user_id === account.id);
      if (!registeredSelf || toBase64Url(registeredSelf.public_key) !== identity.publicKey) {
        throw new Error('La clave pública de este dispositivo no coincide con su clave privada segura. Se bloqueó el diario para evitar un intercambio de claves manipulado.');
      }
      let contentKey: Uint8Array | null = null;
      let keyOwnerUserId = status.keyOwnerUserId ?? account.id;

      if (ownEnvelopeResult.envelope) {
        const envelope = ownEnvelopeResult.envelope;
        const privateKey = await loadJournalDevicePrivateKey(spaceId, account.id, identity.deviceId);
        try {
          contentKey = openJournalKeyEnvelope({
            spaceId, ownerUserId: envelope.key_owner_user_id, recipientUserId: account.id,
            keyVersion: envelope.key_version, recipientPrivateKey: privateKey,
            envelope: {
              algorithm: envelope.algorithm,
              encryptedKey: envelope.encrypted_key,
              nonce: envelope.nonce,
              keyVersion: envelope.key_version,
            },
          });
        } finally { privateKey.fill(0); }
        keyOwnerUserId = envelope.key_owner_user_id;
        await saveJournalContentKey(spaceId, account.id, envelope.key_version, contentKey);
        setStatusText('Clave privada del diario desbloqueada en este dispositivo.');
      } else if (status.currentKeyVersion === null) {
        const memberIds = [...new Set(devicesResult.devices.map(device => device.user_id))];
        if (memberIds.length !== 2) {
          setStatusText('Esperando a que tu pareja abra Momentia y registre su dispositivo para preparar el cifrado.');
          setEntries([]); setKeyVersion(null); setSafetyNumber(''); return;
        }
        contentKey = await loadJournalContentKey(spaceId, account.id, 1) ?? await getRandomBytesAsync(32);
        await saveJournalContentKey(spaceId, account.id, 1, contentKey);
        keyOwnerUserId = account.id;
        setStatusText('Configurando claves privadas en los dos dispositivos…');
      } else {
        contentKey = await loadJournalContentKey(spaceId, account.id, activeVersion);
        keyOwnerUserId = status.keyOwnerUserId ?? '';
        if (!contentKey || !keyOwnerUserId) {
          setStatusText('Este dispositivo aún no tiene la clave del diario. Abre el diario desde el dispositivo vinculado para que pueda provisionar esta nueva instalación.');
          setEntries([]); setKeyVersion(null); setSafetyNumber(''); return;
        }
        setStatusText('Recuperando sobres cifrados para los dispositivos autorizados…');
      }

      if (!contentKey) throw new Error('No se pudo desbloquear la clave de contenido del diario.');
      if (status.keyFingerprint && bytesToHex(sha256(contentKey)) !== status.keyFingerprint) {
        contentKey.fill(0);
        throw new Error('La clave local no coincide con la huella de la versión activa. Se bloqueó la recuperación para evitar distribuir una clave incorrecta.');
      }
      if (activeVersion > 1 && !status.keyFingerprint) {
        contentKey.fill(0);
        throw new Error('La versión rotada no tiene una huella de clave verificable. Se bloqueó la distribución.');
      }
      const activeKeyFingerprint = status.keyFingerprint ?? bytesToHex(sha256(contentKey));
      for (const device of devicesResult.devices) {
        if (device.has_envelope) continue;
        const canProvision = keyOwnerUserId === account.id || contentKey.length === 32;
        if (!canProvision) continue;
        const envelope = await createJournalKeyEnvelope({
          spaceId, ownerUserId: keyOwnerUserId, recipientUserId: device.user_id,
          keyVersion: activeVersion, recipientPublicKey: toBase64Url(device.public_key),
          journalKey: contentKey, randomBytes: getRandomBytesAsync,
        });
        await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-key-envelope`, {
          method: 'PUT',
          body: JSON.stringify({
            deviceId: device.device_id,
            ...(keyOwnerUserId !== account.id ? { sourceDeviceId: identity.deviceId } : {}),
            keyOwnerUserId, keyVersion: activeVersion,
            keyFingerprint: activeKeyFingerprint,
            algorithm: envelope.algorithm, encryptedKey: envelope.encryptedKey, nonce: envelope.nonce,
          }),
        });
      }

      // A replacement device needs every historical content key until all entries
      // have been migrated, not only the current version.
      for (let oldVersion = 1; oldVersion < activeVersion; oldVersion += 1) {
        const oldKey = await loadJournalContentKey(spaceId, account.id, oldVersion).catch(() => null);
        if (!oldKey) continue;
        try {
          const [oldRoster, sourceResult] = await Promise.all([
            apiRequest<{ devices: Device[] }>(
              `/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-keys?keyVersion=${oldVersion}`,
            ),
            apiRequest<{ envelope: ApiEnvelope | null }>(
              `/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-key-envelope/${encodeURIComponent(identity.deviceId)}?keyVersion=${oldVersion}`,
            ),
          ]);
          const sourceEnvelope = sourceResult.envelope;
          if (!sourceEnvelope) continue;
          if (sourceEnvelope.key_fingerprint && bytesToHex(sha256(oldKey)) !== sourceEnvelope.key_fingerprint) {
            throw new Error('La clave histórica local no coincide con su huella. No se distribuirá a otro dispositivo.');
          }
          if (oldVersion > 1 && !sourceEnvelope.key_fingerprint) {
            throw new Error('La versión histórica no tiene una huella verificable. No se distribuirá a otro dispositivo.');
          }
          const historicalFingerprint = sourceEnvelope.key_fingerprint ?? bytesToHex(sha256(oldKey));
          for (const target of oldRoster.devices) {
            if (target.has_envelope) continue;
            const historicalEnvelope = await createJournalKeyEnvelope({
              spaceId, ownerUserId: sourceEnvelope.key_owner_user_id, recipientUserId: target.user_id,
              keyVersion: oldVersion, recipientPublicKey: toBase64Url(target.public_key),
              journalKey: oldKey, randomBytes: getRandomBytesAsync,
            });
            await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-key-envelope`, {
              method: 'PUT',
              body: JSON.stringify({
                deviceId: target.device_id,
                ...(sourceEnvelope.key_owner_user_id !== account.id ? { sourceDeviceId: identity.deviceId } : {}),
                keyOwnerUserId: sourceEnvelope.key_owner_user_id, keyVersion: oldVersion,
                keyFingerprint: historicalFingerprint,
                algorithm: historicalEnvelope.algorithm,
                encryptedKey: historicalEnvelope.encryptedKey,
                nonce: historicalEnvelope.nonce,
              }),
            });
          }
        } finally {
          oldKey.fill(0);
        }
      }
      if (!contentKey) contentKey = await loadJournalContentKey(spaceId, account.id, activeVersion);
      if (!contentKey) throw new Error('No se pudo desbloquear la clave de contenido del diario.');
      setKeyVersion(activeVersion);
      const canonicalRoster = devicesResult.devices
        .map(device => `${device.user_id}:${device.device_id}:${toBase64Url(device.public_key)}`)
        .sort()
        .join('|');
      const fingerprint = bytesToHex(sha256(new TextEncoder().encode(
        `MOMENTIA-COUPLE-SAFETY-V2|${spaceId}|${activeVersion}|${canonicalRoster}|${bytesToHex(sha256(contentKey!))}`,
      )));
      setSafetyNumber(fingerprint);
      const verification = await apiRequest<{ verifiedCount: number; currentUserVerified: boolean; verified: boolean }>(
        `/spaces/${encodeURIComponent(spaceId)}/couple-journal/verification?keyVersion=${activeVersion}&safetyNumber=${fingerprint}`,
      );
      setCurrentUserVerified(verification.currentUserVerified);
      setBothVerified(verification.verified);
      if (!verification.verified) {
        await clearJournalVerifiedState(spaceId, account.id);
        setEntries([]);
        setStatusText(verification.currentUserVerified
          ? 'Tu confirmación está guardada. Falta que tu pareja compare y confirme el mismo código.'
          : 'Compara este código de seguridad con tu pareja. Solo después de que ambos lo confirmen se mostrarán los recuerdos.');
        return;
      }
      await saveJournalVerifiedState(spaceId, account.id, { keyVersion: activeVersion, safetyNumber: fingerprint });
      setStatusText('Código de seguridad confirmado por ambos. Diario cifrado y desbloqueado.');
      await syncPendingOperations().catch(() => []);
      const rows = await apiRequest<ApiEntry[]>(
        `/spaces/${encodeURIComponent(spaceId)}/couple-journal?deviceId=${encodeURIComponent(identity.deviceId)}&limit=100`,
      );
      await cacheEncryptedJournalEntries(spaceId, rows);
      const decrypted: Entry[] = await Promise.all(rows.map(async row => {
        let rowKey: Uint8Array | null = null;
        try {
          rowKey = row.key_version === activeVersion
            ? contentKey
            : await loadJournalContentKey(spaceId, account.id, row.key_version);
          if (!rowKey) return { ...row, plaintext: null };
          return {
            ...row,
            plaintext: decryptJournalEntry({
              spaceId, entryId: row.id, keyVersion: row.key_version, journalKey: rowKey,
              ciphertext: row.ciphertext, nonce: row.nonce,
            }),
          };
        } catch { return { ...row, plaintext: null }; }
        finally { if (rowKey && rowKey !== contentKey) rowKey.fill(0); }
      }));
      const operations = await listSyncOperations(500);
      const pendingDeletes = new Set(operations.filter(operation => operation.operation_type === 'couple.journal.remove'
        && ['QUEUED','UPLOADING','FAILED_RETRYABLE','SERVER_PROCESSING'].includes(operation.state))
        .map(operation => { try { return String((JSON.parse(operation.payload_json) as { entryId?: string }).entryId ?? ''); } catch { return ''; } }));
      const pending: Entry[] = [];
      for (const operation of operations) {
        if (operation.operation_type !== 'couple.journal.create'
          || ['SYNCED','CANCELLED'].includes(operation.state)) continue;
        try {
          const payload = JSON.parse(operation.payload_json) as {
            spaceId?: string; entryId?: string; ciphertext?: string; nonce?: string; keyVersion?: number;
          };
          if (payload.spaceId !== spaceId || !payload.entryId || !payload.ciphertext || !payload.nonce
            || payload.keyVersion !== activeVersion) continue;
          pending.push({
            id: payload.entryId, author_id: account.id, ciphertext: payload.ciphertext, nonce: payload.nonce,
            encryption_version: 1, key_version: activeVersion, created_at: operation.created_at,
            updated_at: operation.updated_at, pending: true,
            plaintext: decryptJournalEntry({
              spaceId, entryId: payload.entryId, keyVersion: activeVersion,
              journalKey: contentKey!, ciphertext: payload.ciphertext, nonce: payload.nonce,
            }),
          });
        } catch { /* Invalid local queue rows are not rendered as plaintext. */ }
      }
      setEntries([...pending, ...decrypted.filter(entry => !pendingDeletes.has(entry.id))]);
    } catch (reason) {
      const profiles = await getCachedSyncSection<Account>('profile').catch(() => []);
      const offlineAccount = profiles[0];
      if (reason instanceof ApiError) {
        if ([401,403,404].includes(reason.status)) {
          const revokedUserId = userId || offlineAccount?.id;
          if (revokedUserId) {
            const saved = await loadJournalVerifiedState(spaceId, revokedUserId).catch(() => null);
            if (saved) await deleteJournalContentKey(spaceId, revokedUserId, saved.keyVersion).catch(() => undefined);
            await clearJournalVerifiedState(spaceId, revokedUserId).catch(() => undefined);
          }
          await cacheEncryptedJournalEntries(spaceId, []).catch(() => undefined);
          const operations = await listSyncOperations(500).catch(() => []);
          for (const operation of operations) {
            if (!['couple.journal.create','couple.journal.remove'].includes(operation.operation_type)
              || !['LOCAL_ONLY','QUEUED','FAILED_RETRYABLE','FAILED_PERMANENT'].includes(operation.state)) continue;
            try {
              const payload = JSON.parse(operation.payload_json) as { spaceId?: string };
              if (payload.spaceId === spaceId) await cancelSyncOperation(operation.operation_id);
            } catch { /* Leave malformed queue rows for the queue recovery audit. */ }
          }
          setEntries([]); setKeyVersion(null); setSafetyNumber('');
          setCurrentUserVerified(false); setBothVerified(false);
          setStatusText('El servidor ya no autoriza este diario. Se cerró el acceso local y se limpió la copia cifrada.');
          setError(reason.message);
          return;
        }
        setError(reason.message);
        return;
      }
      if (!(reason instanceof TypeError)) {
        setError(reason instanceof Error ? reason.message : 'No se pudo abrir el diario privado.');
        return;
      }
      if (offlineAccount?.id) {
        setUserId(offlineAccount.id);
        const verified = await loadJournalVerifiedState(spaceId, offlineAccount.id).catch(() => null);
        if (verified) {
          const cachedKey = await loadJournalContentKey(spaceId, offlineAccount.id, verified.keyVersion).catch(() => null);
          if (cachedKey) {
            const cachedRows = await getCachedEncryptedJournalEntries(spaceId).catch(() => []);
            const cached: Entry[] = cachedRows.map(row => {
              try {
                return { ...row, plaintext: decryptJournalEntry({
                  spaceId, entryId: row.id, keyVersion: row.key_version, journalKey: cachedKey,
                  ciphertext: row.ciphertext, nonce: row.nonce,
                }) };
              } catch { return { ...row, plaintext: null }; }
            });
            const operations = await listSyncOperations(500).catch(() => []);
            const pendingDeletes = new Set(operations.filter(operation => operation.operation_type === 'couple.journal.remove'
              && ['QUEUED','UPLOADING','FAILED_RETRYABLE','SERVER_PROCESSING'].includes(operation.state))
              .map(operation => { try { return String((JSON.parse(operation.payload_json) as { entryId?: string }).entryId ?? ''); } catch { return ''; } }));
            const pending: Entry[] = [];
            for (const operation of operations) {
              if (operation.operation_type !== 'couple.journal.create'
                || ['SYNCED','CANCELLED'].includes(operation.state)) continue;
              try {
                const payload = JSON.parse(operation.payload_json) as {
                  spaceId?: string; entryId?: string; ciphertext?: string; nonce?: string; keyVersion?: number;
                };
                if (payload.spaceId !== spaceId || !payload.entryId || !payload.ciphertext || !payload.nonce
                  || payload.keyVersion !== verified.keyVersion) continue;
                pending.push({
                  id: payload.entryId, author_id: offlineAccount.id, ciphertext: payload.ciphertext, nonce: payload.nonce,
                  encryption_version: 1, key_version: verified.keyVersion, created_at: operation.created_at,
                  updated_at: operation.updated_at, pending: true,
                  plaintext: decryptJournalEntry({
                    spaceId, entryId: payload.entryId, keyVersion: verified.keyVersion, journalKey: cachedKey,
                    ciphertext: payload.ciphertext, nonce: payload.nonce,
                  }),
                });
              } catch { /* Do not display unverified local payloads. */ }
            }
            setKeyVersion(verified.keyVersion); setSafetyNumber(verified.safetyNumber);
            setCurrentUserVerified(true); setBothVerified(true);
            setEntries([...pending, ...cached.filter(entry => !pendingDeletes.has(entry.id))]);
            cachedKey.fill(0);
            setStatusText('Sin conexión: mostrando recuerdos cifrados guardados y operaciones pendientes. Los permisos se actualizarán al reconectar.');
            setError('');
          } else setError(reason instanceof Error ? reason.message : 'No se pudo abrir el diario privado.');
        } else setError(reason instanceof Error ? reason.message : 'No hay una verificación local previa para abrir el diario sin conexión.');
      } else setError(reason instanceof Error ? reason.message : 'No se pudo abrir el diario privado.');
    } finally { setLoading(false); }
  }, [spaceId]);

  useEffect(() => { void load(); }, [load]);

  const rotateJournalKey = () => {
    if (!userId || !deviceId || keyVersion === null || !bothVerified || busy) return;
    if (entries.some(entry => entry.key_version !== keyVersion)) {
      setError('Primero migra todos los recuerdos de la versión anterior antes de volver a rotar la clave.');
      return;
    }
    Alert.alert(
      'Rotar claves del diario',
      'Se generará una clave nueva y se distribuirá cifrada a todos los dispositivos activos. Cada integrante deberá confirmar el nuevo código y migrar sus propios recuerdos. Un dispositivo revocado no recibirá la nueva clave. Las copias descargadas antes de revocarlo no pueden borrarse a distancia.',
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Rotar clave', style: 'destructive', onPress: () => {
          void (async () => {
            setBusy(true); setError('');
            let nextKey: Uint8Array | null = null;
            let attemptedVersion: number | null = null;
            let attemptedFingerprint: string | null = null;
            try {
              const pendingOperations = await listSyncOperations(500);
              const unsyncedJournalDrafts = pendingOperations.filter(operation =>
                operation.operation_type === 'couple.journal.create'
                && !['SYNCED','CANCELLED'].includes(operation.state));
              if (unsyncedJournalDrafts.length > 0) {
                throw new Error('Sincroniza primero los recuerdos pendientes antes de rotar la clave. No se modificaron las claves.');
              }
              const status = await apiRequest<KeyStatus>(`/spaces/${encodeURIComponent(spaceId)}/couple-journal/key-status`);
              const nextVersion = Math.max(status.currentKeyVersion ?? 0, keyVersion) + 1;
              attemptedVersion = nextVersion;
              const roster = await apiRequest<{ devices: Device[] }>(
                `/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-keys`,
              );
              if (roster.devices.length < 2 || new Set(roster.devices.map(item => item.user_id)).size !== 2) {
                throw new Error('Se necesitan dispositivos activos de ambos integrantes para rotar la clave.');
              }
              nextKey = await getRandomBytesAsync(32);
              const keyFingerprint = bytesToHex(sha256(nextKey));
              attemptedFingerprint = keyFingerprint;
              await saveJournalContentKey(spaceId, userId, nextVersion, nextKey);
              for (const target of roster.devices) {
                const envelope = await createJournalKeyEnvelope({
                  spaceId, ownerUserId: userId, recipientUserId: target.user_id,
                  keyVersion: nextVersion, recipientPublicKey: toBase64Url(target.public_key),
                  journalKey: nextKey, randomBytes: getRandomBytesAsync,
                });
                await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-key-envelope`, {
                  method: 'PUT',
                  body: JSON.stringify({
                    deviceId: target.device_id, keyOwnerUserId: userId, keyVersion: nextVersion, keyFingerprint,
                    algorithm: envelope.algorithm, encryptedKey: envelope.encryptedKey, nonce: envelope.nonce,
                  }),
                });
              }
              setStatusText('Clave nueva distribuida mediante sobres cifrados. Ambos integrantes deben comparar el nuevo código de seguridad.');
              await clearJournalVerifiedState(spaceId, userId);
              setBothVerified(false); setCurrentUserVerified(false); setEntries([]);
              await load();
            } catch (reason) {
              if (attemptedVersion !== null && userId) {
                try {
                  const current = await apiRequest<KeyStatus>(`/spaces/${encodeURIComponent(spaceId)}/couple-journal/key-status`);
                  if (current.currentKeyVersion !== attemptedVersion || current.keyFingerprint !== attemptedFingerprint) {
                    await deleteJournalContentKey(spaceId, userId, attemptedVersion);
                  }
                } catch { /* Keep a possibly accepted key if server state cannot be checked safely. */ }
              }
              setError(reason instanceof Error ? reason.message : 'No se pudo rotar la clave del diario.');
            } finally {
              nextKey?.fill(0);
              setBusy(false);
            }
          })();
        } },
      ],
    );
  };

  const migrateOwnEntries = async () => {
    if (!userId || keyVersion === null || !bothVerified || busy) return;
    const pending = entries.filter(entry => entry.author_id === userId
      && entry.key_version !== keyVersion && entry.plaintext !== null);
    if (pending.length === 0) {
      setError(entries.some(entry => entry.key_version !== keyVersion)
        ? 'Hay recuerdos de tu pareja pendientes de migración. Tu pareja debe abrir el diario y migrar sus propios recuerdos.'
        : '');
      return;
    }
    setBusy(true); setError('');
    let activeKey: Uint8Array | null = null;
    try {
      activeKey = await loadJournalContentKey(spaceId, userId, keyVersion);
      if (!activeKey) throw new Error('No está disponible la clave nueva en este dispositivo.');
      for (const entry of pending) {
        const oldKey = await loadJournalContentKey(spaceId, userId, entry.key_version);
        if (!oldKey) throw new Error(`No se puede recuperar la clave anterior para el recuerdo ${entry.id}.`);
        let encrypted: Awaited<ReturnType<typeof encryptJournalEntry>>;
        try {
          encrypted = await encryptJournalEntry({
            spaceId, entryId: entry.id, keyVersion, journalKey: activeKey,
            plaintext: entry.plaintext!, randomBytes: getRandomBytesAsync,
          });
        } finally { oldKey.fill(0); }
        await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/couple-journal/${encodeURIComponent(entry.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            ciphertext: encrypted.ciphertext, nonce: encrypted.nonce,
            encryptionVersion: encrypted.encryptionVersion, keyVersion,
          }),
        });
      }
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudieron migrar todos tus recuerdos.');
    } finally {
      activeKey?.fill(0);
      setBusy(false);
    }
  };

  const revokeOtherDevice = (target: Device) => {
    if (!userId || target.user_id !== userId || target.device_id === deviceId) return;
    Alert.alert(
      'Revocar dispositivo',
      'Ese dispositivo dejará de recibir claves nuevas y se invalidará la confirmación de seguridad de la pareja. Tendrán que comparar y confirmar el nuevo código en ambos teléfonos.',
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Revocar', style: 'destructive', onPress: () => {
          void (async () => {
            setBusy(true); setError('');
            try {
              await apiRequest(
                `/spaces/${encodeURIComponent(spaceId)}/couple-journal/device-keys/${encodeURIComponent(target.device_id)}`,
                { method: 'DELETE' },
              );
              setStatusText('Dispositivo revocado. El código de seguridad debe confirmarse nuevamente en ambos teléfonos.');
              await load();
            } catch (reason) {
              setError(reason instanceof Error ? reason.message : 'No se pudo revocar el dispositivo.');
            } finally { setBusy(false); }
          })();
        } },
      ],
    );
  };

  const confirmSafetyNumber = async () => {
    if (!deviceId || keyVersion === null || !safetyNumber) return;
    setBusy(true); setError('');
    try {
      await apiRequest(`/spaces/${encodeURIComponent(spaceId)}/couple-journal/verification`, {
        method: 'PUT',
        body: JSON.stringify({ deviceId, keyVersion, safetyNumber }),
      });
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo confirmar el código de seguridad.');
    } finally { setBusy(false); }
  };

  const saveEntry = async () => {
    const text = draft.trim();
    if (!text || !userId || keyVersion === null || !bothVerified) return;
    if (entries.some(entry => entry.key_version !== keyVersion)) {
      setError('Primero ambos deben migrar sus recuerdos a la nueva clave.');
      return;
    }
    setBusy(true); setError('');
    try {
      const key = await loadJournalContentKey(spaceId, userId, keyVersion);
      if (!key) throw new Error('La clave privada del diario no está disponible en este dispositivo.');
      const entryId = randomUUID();
      let encrypted: Awaited<ReturnType<typeof encryptJournalEntry>>;
      try {
        encrypted = await encryptJournalEntry({
          spaceId, entryId, keyVersion, journalKey: key, plaintext: text, randomBytes: getRandomBytesAsync,
        });
      } finally { key.fill(0); }
      const operationId = await enqueueSyncOperation({
        entityId: entryId,
        type: 'couple.journal.create',
        payload: {
          spaceId, entryId, ciphertext: encrypted.ciphertext, nonce: encrypted.nonce,
          encryptionVersion: encrypted.encryptionVersion, keyVersion: encrypted.keyVersion,
        },
      });
      const createdAt = new Date().toISOString();
      setEntries(current => [{
        id: entryId, author_id: userId, ciphertext: encrypted.ciphertext, nonce: encrypted.nonce,
        encryption_version: encrypted.encryptionVersion, key_version: encrypted.keyVersion,
        created_at: createdAt, updated_at: createdAt, plaintext: text, pending: true,
      }, ...current]);
      setDraft('');
      const results = await syncPendingOperations().catch(() => []);
      const result = results.find(item => item.operationId === operationId);
      if (result?.state === 'SYNCED') await load();
      else if (result?.state === 'FAILED_PERMANENT') {
        setError('El servidor rechazó la sincronización. El recuerdo cifrado permanece guardado localmente; revisa permisos o vuelve a conectar.');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'No se pudo guardar el recuerdo.');
    } finally { setBusy(false); }
  };

  const deleteEntry = (entry: Entry) => {
    if (entry.author_id !== userId) return;
    Alert.alert('Eliminar recuerdo', 'Se eliminará el recuerdo cifrado del espacio compartido.', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Eliminar', style: 'destructive', onPress: () => {
        void (async () => {
          setBusy(true);
          try {
            const operations = await listSyncOperations(500);
            const createOperation = operations.find(operation =>
              operation.operation_type === 'couple.journal.create' && operation.entity_id === entry.id
              && operation.state !== 'SYNCED' && operation.state !== 'CANCELLED');
            if (createOperation && ['QUEUED','FAILED_RETRYABLE','FAILED_PERMANENT'].includes(createOperation.state)) {
              await cancelSyncOperation(createOperation.operation_id);
              setEntries(current => current.filter(item => item.id !== entry.id));
            } else {
              const removalOperationId = await enqueueSyncOperation({
                entityId: entry.id,
                type: 'couple.journal.remove',
                payload: { spaceId, entryId: entry.id },
                ...(createOperation ? { dependencyIds: [createOperation.operation_id] } : {}),
              });
              await deleteCachedEncryptedJournalEntry(spaceId, entry.id);
              setEntries(current => current.filter(item => item.id !== entry.id));
              const results = await syncPendingOperations().catch(() => []);
              const removal = results.find(item => item.operationId === removalOperationId);
              if (removal?.state === 'FAILED_PERMANENT') {
                setError('El servidor no aceptó eliminar el recuerdo. Actualiza el diario cuando tengas conexión.');
              }
            }
          } catch (reason) {
            setError(reason instanceof Error ? reason.message : 'No se pudo eliminar el recuerdo.');
          } finally { setBusy(false); }
        })();
      } },
    ]);
  };


  return (
    <ScrollView style={styles.safe} contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>MOMENTIA / DIARIO PRIVADO</Text>
      <Text style={styles.title}>{spaceName}</Text>
      <Text style={styles.subtitle}>Tus recuerdos se cifran en este dispositivo antes de enviarse. El servidor almacena únicamente el contenido cifrado y los sobres de clave.</Text>
      <View style={styles.statusCard}>
        <Text style={styles.statusTitle}>Protección del diario</Text>
        <Text style={styles.statusText}>{statusText}</Text>
        {deviceId ? <Text style={styles.device}>Dispositivo vinculado · {deviceId.slice(0, 8)}</Text> : null}
        <Pressable onPress={() => void load()} style={styles.refresh}><Text style={styles.refreshText}>Comprobar estado</Text></Pressable>
      </View>
      {devices.length > 0 ? <View style={styles.statusCard}>
        <Text style={styles.statusTitle}>Dispositivos vinculados</Text>
        <Text style={styles.statusText}>Solo puedes revocar tus propios dispositivos. Al cambiar la lista, ambos integrantes deben volver a comparar el código de seguridad.</Text>
        {devices.map(device => <View key={device.device_id} style={styles.deviceRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.deviceName}>{device.user_id === userId ? 'Tu dispositivo' : 'Dispositivo de tu pareja'}{device.device_id === deviceId ? ' · Este teléfono' : ''}</Text>
            <Text style={styles.device}>{device.device_id.slice(0, 8)} · {device.has_envelope ? 'Clave vinculada' : 'Pendiente de clave'}</Text>
          </View>
          {device.user_id === userId && device.device_id !== deviceId ? <Pressable disabled={busy} onPress={() => revokeOtherDevice(device)} style={styles.revoke}>
            <Text style={styles.revokeText}>Revocar</Text>
          </Pressable> : null}
        </View>)}
      </View> : null}
      {!!safetyNumber && keyVersion !== null ? <View style={styles.statusCard}>
        <Text style={styles.statusTitle}>Código de seguridad compartido</Text>
        <Text selectable style={styles.safetyNumber}>{safetyNumber.match(/.{1,4}/g)?.join(' ')}</Text>
        <Text style={styles.statusText}>Compara los 64 caracteres con tu pareja por un canal independiente. Si no coinciden, no confirmes y no escribas en el diario.</Text>
        {!bothVerified && !currentUserVerified ? <Pressable disabled={busy} onPress={() => void confirmSafetyNumber()} style={styles.primary}>
          <Text style={styles.primaryText}>Confirmo que coincide</Text>
        </Pressable> : null}
        {currentUserVerified && !bothVerified ? <Text style={styles.statusText}>Tu confirmación quedó registrada. Esperando a tu pareja.</Text> : null}
        {bothVerified ? <Text style={styles.verified}>✓ Ambos dispositivos confirmaron el mismo código.</Text> : null}
      </View> : null}
      {keyVersion !== null && bothVerified ? <View style={styles.statusCard}>
        <Text style={styles.statusTitle}>Mantenimiento de claves</Text>
        <Text style={styles.statusText}>La rotación crea una clave nueva para todos los dispositivos activos. Los recuerdos anteriores se vuelven a cifrar por su autor; hasta terminar, no se permiten nuevos recuerdos.</Text>
        <Pressable disabled={busy || entries.some(entry => entry.key_version !== keyVersion)} onPress={rotateJournalKey} style={[styles.primary, (busy || entries.some(entry => entry.key_version !== keyVersion)) && styles.disabled]}>
          <Text style={styles.primaryText}>Rotar claves del diario</Text>
        </Pressable>
        {entries.some(entry => entry.key_version !== keyVersion) ? <Pressable disabled={busy} onPress={() => void migrateOwnEntries()} style={[styles.primary, busy && styles.disabled]}>
          <Text style={styles.primaryText}>Migrar mis recuerdos a la clave nueva</Text>
        </Pressable> : null}
        {entries.some(entry => entry.key_version !== keyVersion && entry.author_id !== userId) ? <Text style={styles.statusText}>Falta que tu pareja migre los recuerdos que escribió.</Text> : null}
      </View> : null}
      {keyVersion !== null && bothVerified ? <View style={styles.composer}>
        <Text style={styles.sectionTitle}>Guardar un recuerdo</Text>
        <TextInput
          value={draft} onChangeText={setDraft} multiline maxLength={8000}
          placeholder="Escribe algo que quieras conservar…"
          placeholderTextColor="#8D98AA" style={styles.input}
        />
        <Pressable disabled={busy || !draft.trim()} onPress={() => void saveEntry()} style={[styles.primary, (busy || !draft.trim()) && styles.disabled]}>
          <Text style={styles.primaryText}>Cifrar y guardar</Text>
        </Pressable>
      </View> : null}
      <Text style={styles.sectionTitle}>Nuestros recuerdos ({entries.length})</Text>
      {loading ? <ActivityIndicator color="#D6E4FF" style={{ marginTop: 16 }} /> : null}
      {!loading && entries.length === 0 ? <Text style={styles.empty}>Todavía no hay recuerdos disponibles en este dispositivo.</Text> : null}
      {bothVerified ? entries.map(entry => <View key={entry.id} style={styles.entry}>
        <Text style={styles.date}>{formatDate(entry.created_at)}{entry.pending ? ' · Pendiente de sincronización' : entry.author_id === userId ? ' · Tú' : ' · Pareja'}</Text>
        <Text style={styles.entryText}>{entry.plaintext ?? 'No se pudo autenticar o descifrar este recuerdo en este dispositivo.'}</Text>
        {entry.author_id === userId ? <Pressable onPress={() => deleteEntry(entry)} style={styles.delete}><Text style={styles.deleteText}>Eliminar</Text></Pressable> : null}
      </View>) : null}
      {!!error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {busy ? <ActivityIndicator color="#D6E4FF" style={{ marginTop: 14 }} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#10131A' }, content: { padding: 22, paddingTop: 34, paddingBottom: 56 },
  eyebrow: { color: '#98A5BA', fontSize: 10, letterSpacing: 2, fontWeight: '700' }, title: { color: '#FFFFFF', fontSize: 28, fontWeight: '800', marginTop: 10 },
  subtitle: { color: '#AAB4C5', fontSize: 13, lineHeight: 20, marginTop: 8 }, statusCard: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 16, padding: 15, marginTop: 20 },
  statusTitle: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' }, statusText: { color: '#C5D0E0', fontSize: 12, lineHeight: 18, marginTop: 7 },
  device: { color: '#8D9BB0', fontSize: 10, marginTop: 8 },
  deviceRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: '#30394A' },
  deviceName: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  revoke: { backgroundColor: '#3A2529', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10 },
  revokeText: { color: '#F0A09A', fontSize: 10, fontWeight: '800' }, refresh: { alignSelf: 'flex-start', paddingVertical: 8 }, refreshText: { color: '#D6E4FF', fontSize: 11, fontWeight: '700' },
  composer: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 16, padding: 15, marginTop: 18, marginBottom: 22 },
  sectionTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginTop: 20, marginBottom: 10 }, input: { minHeight: 120, maxHeight: 220, textAlignVertical: 'top', color: '#FFFFFF', backgroundColor: '#252D3B', borderRadius: 12, padding: 12, fontSize: 13, lineHeight: 20, marginTop: 8 },
  primary: { backgroundColor: '#D6E4FF', borderRadius: 11, padding: 13, alignItems: 'center', marginTop: 12 }, primaryText: { color: '#10131A', fontSize: 12, fontWeight: '800' }, disabled: { opacity: 0.5 },
  safetyNumber: { color: '#FFFFFF', fontSize: 18, letterSpacing: 1.2, lineHeight: 28, fontWeight: '800', marginTop: 12 }, verified: { color: '#9BC7A5', fontSize: 11, fontWeight: '800', marginTop: 10 },
  empty: { color: '#AAB4C5', fontSize: 12, lineHeight: 18, marginTop: 6 }, entry: { backgroundColor: '#1A202C', borderColor: '#30394A', borderWidth: 1, borderRadius: 14, padding: 14, marginTop: 10 },
  date: { color: '#8D9BB0', fontSize: 10, fontWeight: '700' }, entryText: { color: '#F2F5FA', fontSize: 13, lineHeight: 21, marginTop: 10 }, delete: { alignSelf: 'flex-end', paddingTop: 12 }, deleteText: { color: '#F0A09A', fontSize: 10, fontWeight: '700' },
  error: { color: '#F0A09A', fontSize: 12, lineHeight: 18, marginTop: 16 },
});
