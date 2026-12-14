import * as SecureStore from 'expo-secure-store';
import { notifySessionChanged } from './session-events';
import { clearAccountScopedLocalData } from '../storage/database';

const ACCESS_TOKEN_KEY = 'momentia.access-token';
const REFRESH_TOKEN_KEY = 'momentia.refresh-token';

export const tokenStore = {
  get: () => SecureStore.getItemAsync(ACCESS_TOKEN_KEY),
  getRefresh: () => SecureStore.getItemAsync(REFRESH_TOKEN_KEY),
  set: async (token: string) => {
    await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, token);
    notifySessionChanged();
  },
  setSession: async (accessToken: string, refreshToken: string) => {
    await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, accessToken);
    await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, refreshToken);
    notifySessionChanged();
  },
  clear: async () => {
    await Promise.all([
      SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY),
      SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY),
    ]);
    try {
      await clearAccountScopedLocalData();
    } catch {
      // Credentials must still be cleared even if local-cache cleanup fails.
    }
    notifySessionChanged();
  },
};
