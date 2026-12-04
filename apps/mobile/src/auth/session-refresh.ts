import { env } from '../config/env';
import { tokenStore } from './token-store';

type RefreshResponse = {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshExpiresAt: string;
  sessionId: string;
};

let refreshInFlight: Promise<string | null> | null = null;

export async function refreshMomentiaSession(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refreshToken = await tokenStore.getRefresh();
    if (!refreshToken) return null;
    const response = await fetch(`${env.apiUrl}/auth/sessions/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (!response.ok) {
      await tokenStore.clear();
      return null;
    }
    const session = await response.json() as RefreshResponse;
    await tokenStore.setSession(session.accessToken, session.refreshToken);
    return session.accessToken;
  })().finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}
