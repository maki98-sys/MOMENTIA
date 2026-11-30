import { signOut, type User } from 'firebase/auth';
import { apiRequest } from '../api/client';
import { getFirebaseAuth } from './firebase-client';
import { tokenStore } from './token-store';

interface MomentiaSessionResponse {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshExpiresAt: string;
  sessionId: string;
}

async function persistSession(session: MomentiaSessionResponse): Promise<MomentiaSessionResponse> {
  if (!session.accessToken || !session.refreshToken || session.tokenType !== 'Bearer') {
    throw new Error('La API devolvió una sesión MOMENTIA inválida.');
  }
  await tokenStore.set(session.accessToken);
  await tokenStore.setRefresh(session.refreshToken);
  return session;
}

/** Exchange a signed Firebase ID token for an independent MOMENTIA session. */
export async function createMomentiaSession(user: User): Promise<MomentiaSessionResponse> {
  const firebaseIdToken = await user.getIdToken();
  const session = await apiRequest<MomentiaSessionResponse>('/auth/sessions', {
    method: 'POST',
    authenticated: false,
    headers: { Authorization: `Bearer ${firebaseIdToken}` },
    body: JSON.stringify({}),
  });
  return persistSession(session);
}

/** Rotate the MOMENTIA refresh token; Firebase credentials remain provider-owned. */
export async function refreshMomentiaSession(): Promise<MomentiaSessionResponse> {
  const refreshToken = await tokenStore.getRefresh();
  if (!refreshToken) throw new Error('No existe una sesión MOMENTIA que pueda renovarse.');

  const session = await apiRequest<MomentiaSessionResponse>('/auth/sessions/refresh', {
    method: 'POST',
    authenticated: false,
    body: JSON.stringify({ refreshToken }),
  });
  return persistSession(session);
}

/** Revoke the server session where possible, then always clear local credentials. */
export async function signOutMomentia(): Promise<void> {
  let requestError: unknown;
  try {
    await apiRequest('/auth/sessions/current', { method: 'DELETE' });
  } catch (error) {
    requestError = error;
  } finally {
    await tokenStore.clearAll();
    try {
      await signOut(getFirebaseAuth());
    } catch (error) {
      if (!requestError) requestError = error;
    }
  }
  if (requestError) throw requestError;
}
