import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { apiRequest } from '../api/client';

const DEVICE_KEY = 'momentia.device-key';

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
export async function registerPushDevice(projectId: string): Promise<{
  permission: 'granted' | 'denied';
  device: RegisteredDevice;
}> {
  if (!projectId.trim()) throw new Error('Falta configurar el EAS projectId de Momentia.');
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
    pushToken = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  }

  return { permission: granted ? 'granted' : 'denied', device: await saveDevice(pushToken) };
}

/** Persist Expo token rotations using the same stable device key. */
export function subscribeToPushTokenRotation(
  onError?: (error: unknown) => void,
): Notifications.Subscription {
  return Notifications.addPushTokenListener(token => {
    void saveDevice(token.data).catch(error => onError?.(error));
  });
}

export async function heartbeatPushDevice(deviceId: string): Promise<{ id: string; last_seen_at: string }> {
  return apiRequest('/auth/devices/' + encodeURIComponent(deviceId) + '/heartbeat', { method: 'POST' });
}

export async function revokePushDevice(deviceId: string): Promise<{
  revoked: boolean;
  revokedSessions: number;
  cancelledPushDeliveries: number;
}> {
  return apiRequest('/auth/devices/' + encodeURIComponent(deviceId), { method: 'DELETE' });
}
