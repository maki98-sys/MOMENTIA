import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  getReactNativePersistence,
  initializeAuth,
  type Auth,
} from 'firebase/auth';
import { env, hasFirebaseConfiguration } from '../config/env';

let cachedAuth: Auth | undefined;

export function getFirebaseAuth(): Auth {
  if (cachedAuth) return cachedAuth;
  if (!hasFirebaseConfiguration()) {
    throw new Error('Firebase todavía no está configurado. Completa las variables EXPO_PUBLIC_FIREBASE_*.');
  }

  const app = getApps().length > 0
    ? getApp()
    : initializeApp({
        apiKey: env.firebase.apiKey,
        authDomain: env.firebase.authDomain,
        projectId: env.firebase.projectId,
        appId: env.firebase.appId,
        messagingSenderId: env.firebase.messagingSenderId,
      });

  try {
    cachedAuth = initializeAuth(app, {
      persistence: getReactNativePersistence(AsyncStorage),
    });
  } catch {
    // Fast Refresh may initialize the default Auth instance more than once.
    cachedAuth = getAuth(app);
  }
  return cachedAuth;
}
