import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { apiRequest } from '../api/client';
import { env } from '../config/env';

const DEVICE_KEY = 'momentia.device-key';
const REGISTERED_DEVICE_ID = 'momentia.registered-device-id';

type RegisteredDevice = {
  id: string;
  platform: 'ios' | 'android';
  last_seen_at: string;
  created_at: string;
};

type DevicePlatform = 'ios' | 'android';

function nativePlatform(): DevicePlatform {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    throw new Error('Las notificaciones push solo están habilitadas en iOS y Android.');
  }
  return Platform.OS;
}

export async function getRegisteredDeviceId(): Promise<string | null> {
  return SecureStore.getItemAsync(REGISTERED_DEVICE_ID);
}

async function getDeviceKey(): Promise<string> {
  const stored = await SecureStore.getItemAsync(DEVICE_KEY);
  if (stored) return stored;
  const created = Crypto.randomUUID();
  await SecureStore.setItemAsync(DEVICE_KEY, created);
  return created;
}

async function saveDevice(pushToken: string | null): Promise<RegisteredDevice> {
  const platform = nativePlatform();
  const deviceKey = await getDeviceKey();
  return apiRequest<RegisteredDevice>('/auth/devices', {
    method: 'POST',
    body: JSON.stringify({ deviceKey, platform, pushToken }),
  });
}

/** Call after authentication and only after the user opts into notifications. */
export async function registerPushDevice(projectId: string = env.easProjectId ?? ''): Promise<{
  permission: 'granted' | 'denied';
  device: RegisteredDevice;
}> {
  const platform = nativePlatform();

  if (platform === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Notificaciones',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }

  let permissions = await Notifications.getPermissionsAsync();
  if (!permissions.granted && permissions.ios?.status !== Notifications.IosAuthorizationStatus.PROVISIONAL) {
    permissions = await Notifications.requestPermissionsAsync();
  }

  const granted = permissions.granted
    || permissions.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
  let pushToken: string | null = null;
  if (granted) {
    if (!projectId.trim()) throw new Error('Falta configurar el EAS projectId de Momentia.');
    pushToken = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  }

  const device = await saveDevice(pushToken);
  await SecureStore.setItemAsync(REGISTERED_DEVICE_ID, device.id);
  return { permission: granted ? 'granted' : 'denied', device };
}

/** Persist Expo token rotations using the same stable device key. */
export function subscribeToPushTokenRotation(
  onError?: (error: unknown) => void,
  projectId: string = env.easProjectId ?? '',
): ReturnType<typeof Notifications.addPushTokenListener> {
  return Notifications.addPushTokenListener(() => {
    // The native device token emitted by this listener is not an Expo push
    // token. Exchange it through Expo's service before persisting it in the API.
    void (async () => {
      if (!projectId.trim()) throw new Error('Falta configurar el EAS projectId de Momentia.');
      const expoToken = await Notifications.getExpoPushTokenAsync({ projectId });
      await saveDevice(expoToken.data);
    })().catch(error => onError?.(error));
  });
}

export async function heartbeatPushDevice(deviceId?: string): Promise<{ id: string; last_seen_at: string }> {
  const id = deviceId ?? await SecureStore.getItemAsync(REGISTERED_DEVICE_ID);
  if (!id) throw new Error('Este dispositivo todavía no está registrado.');
  return apiRequest('/auth/devices/' + encodeURIComponent(id) + '/heartbeat', { method: 'POST' });
}

export async function revokePushDevice(deviceId?: string): Promise<{
  revoked: boolean;
  revokedSessions: number;
  cancelledPushDeliveries: number;
}> {
  const id = deviceId ?? await SecureStore.getItemAsync(REGISTERED_DEVICE_ID);
  if (!id) return { revoked: false, revokedSessions: 0, cancelledPushDeliveries: 0 };
  const result = await apiRequest<{ revoked: boolean; revokedSessions: number; cancelledPushDeliveries: number }>(
    '/auth/devices/' + encodeURIComponent(id), { method: 'DELETE' },
  );
  await SecureStore.deleteItemAsync(REGISTERED_DEVICE_ID);
  return result;
}
