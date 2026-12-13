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

/** Only definitive authentication rejection invalidates the stored refresh credential. */
export function shouldClearRefreshSession(status: number): boolean {
  return status === 401 || status === 403;
}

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
      if (shouldClearRefreshSession(response.status)) {
        await tokenStore.clear();
      }
      // A transient service/rate-limit response must not erase a valid refresh
      // credential; the original request remains retryable by its caller.
      return null;
    }
    const session = await response.json() as RefreshResponse;
    await tokenStore.setSession(session.accessToken, session.refreshToken);
    return session.accessToken;
  })().finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}
