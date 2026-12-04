import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { env } from '../config/env';
import { tokenStore } from './token-store';

type FirebaseTokenResponse = {
  idToken: string;
  refreshToken: string;
  localId: string;
  email: string;
  expiresIn: string;
};

type FirebaseErrorResponse = { error?: { message?: string } };
type FirebaseUserLookup = { users?: Array<{ email?: string; emailVerified?: boolean }> };
type MomentiaSessionResponse = {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshExpiresAt: string;
  sessionId: string;
};

const DEVICE_KEY = 'momentia.device-key';
const REGISTERED_DEVICE_ID = 'momentia.registered-device-id';

function firebaseUrl(method: string): string {
  if (!env.firebaseApiKey) throw new Error('Firebase no está configurado en esta instalación.');
  return `https://identitytoolkit.googleapis.com/v1/${method}?key=${encodeURIComponent(env.firebaseApiKey)}`;
}

async function firebaseRequest<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(firebaseUrl(method), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null) as (T & FirebaseErrorResponse) | null;
  if (!response.ok) {
    const code = payload?.error?.message ?? 'UNKNOWN';
    const messages: Record<string, string> = {
      EMAIL_EXISTS: 'Este correo ya está registrado. Inicia sesión.',
      INVALID_LOGIN_CREDENTIALS: 'El correo o la contraseña no son correctos.',
      EMAIL_NOT_FOUND: 'No existe una cuenta con este correo.',
      INVALID_PASSWORD: 'El correo o la contraseña no son correctos.',
      USER_DISABLED: 'Esta cuenta está desactivada.',
      WEAK_PASSWORD: 'La contraseña debe tener al menos 6 caracteres.',
      TOO_MANY_ATTEMPTS_TRY_LATER: 'Demasiados intentos. Espera un momento y vuelve a intentarlo.',
      INVALID_EMAIL: 'Escribe un correo electrónico válido.',
    };
    throw new Error(messages[code] ?? 'No se pudo completar la autenticación. Revisa la configuración e inténtalo de nuevo.');
  }
  return payload as T;
}

async function lookupFirebaseUser(idToken: string): Promise<{ emailVerified: boolean }> {
  const result = await firebaseRequest<FirebaseUserLookup>('accounts:lookup', { idToken });
  const user = result.users?.[0];
  if (!user) throw new Error('Firebase no devolvió los datos de esta cuenta.');
  return { emailVerified: user.emailVerified === true };
}

async function momentiaRequest<T>(path: string, idToken: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${env.apiUrl}${path}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null) as (T & { message?: string }) | null;
  if (!response.ok) {
    throw new Error(payload?.message ?? 'No se pudo crear la sesión de MOMENTIA.');
  }
  return payload as T;
}

async function createMomentiaSession(firebase: FirebaseTokenResponse): Promise<void> {
  const deviceKey = await getDeviceKey();
  const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web';

  // Register the device using the verified Firebase identity before creating
  // the app-specific session. The backend validates the Firebase ID token.
  const device = await momentiaRequest<{ id: string }>('/auth/devices', firebase.idToken, {
    deviceKey,
    platform,
  });
  const session = await momentiaRequest<MomentiaSessionResponse>('/auth/sessions', firebase.idToken, {
    deviceId: device.id,
  });
  await tokenStore.setSession(session.accessToken, session.refreshToken);
  await SecureStore.setItemAsync(REGISTERED_DEVICE_ID, device.id);
}

async function getDeviceKey(): Promise<string> {
  const stored = await SecureStore.getItemAsync(DEVICE_KEY);
  if (stored) return stored;
  const created = Crypto.randomUUID();
  await SecureStore.setItemAsync(DEVICE_KEY, created);
  return created;
}

export async function signInWithEmail(email: string, password: string): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !password) throw new Error('Completa tu correo y contraseña.');
  const firebase = await firebaseRequest<FirebaseTokenResponse>('accounts:signInWithPassword', {
    email: normalizedEmail,
    password,
    returnSecureToken: true,
  });
  const user = await lookupFirebaseUser(firebase.idToken);
  if (!user.emailVerified) {
    await firebaseRequest('accounts:sendOobCode', {
      requestType: 'VERIFY_EMAIL',
      idToken: firebase.idToken,
    });
    throw new Error('Tu correo aún no está verificado. Te enviamos un nuevo enlace de verificación.');
  }
  await createMomentiaSession(firebase);
}

export async function signUpWithEmail(email: string, password: string): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail.includes('@')) throw new Error('Escribe un correo electrónico válido.');
  if (password.length < 8) throw new Error('Usa una contraseña de al menos 8 caracteres.');
  const firebase = await firebaseRequest<FirebaseTokenResponse>('accounts:signUp', {
    email: normalizedEmail,
    password,
    returnSecureToken: true,
  });
  await firebaseRequest('accounts:sendOobCode', {
    requestType: 'VERIFY_EMAIL',
    idToken: firebase.idToken,
  });
}

export async function sendPasswordReset(email: string): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail.includes('@')) throw new Error('Escribe un correo electrónico válido.');
  await firebaseRequest('accounts:sendOobCode', {
    requestType: 'PASSWORD_RESET',
    email: normalizedEmail,
  });
}

export async function signOut(): Promise<void> {
  try {
    const accessToken = await tokenStore.get();
    if (accessToken) {
      await fetch(`${env.apiUrl}/auth/sessions/current`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    }
  } finally {
    await tokenStore.clear();
    await SecureStore.deleteItemAsync(REGISTERED_DEVICE_ID);
  }
}
