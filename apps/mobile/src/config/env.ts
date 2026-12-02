import { z } from 'zod';

const EnvSchema = z.object({
  EXPO_PUBLIC_API_URL: z.string().url().default('http://localhost:3000/api/v1'),
  EXPO_PUBLIC_EAS_PROJECT_ID: z.string().uuid().optional(),
  EXPO_PUBLIC_FIREBASE_API_KEY: z.string().optional(),
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: z.string().optional(),
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: z.string().optional(),
  EXPO_PUBLIC_FIREBASE_APP_ID: z.string().optional(),
  EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: z.string().optional(),
});

const parsed = EnvSchema.safeParse({
  EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
  EXPO_PUBLIC_EAS_PROJECT_ID: process.env.EXPO_PUBLIC_EAS_PROJECT_ID,
  EXPO_PUBLIC_FIREBASE_API_KEY: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
  EXPO_PUBLIC_FIREBASE_APP_ID: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
  EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
});

if (!parsed.success) {
  throw new Error('MOMENTIA mobile environment is invalid.');
}

export const env = {
  apiUrl: parsed.data.EXPO_PUBLIC_API_URL.replace(/\/$/, ''),
  easProjectId: parsed.data.EXPO_PUBLIC_EAS_PROJECT_ID,
  firebase: {
    apiKey: parsed.data.EXPO_PUBLIC_FIREBASE_API_KEY,
    authDomain: parsed.data.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
    projectId: parsed.data.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
    appId: parsed.data.EXPO_PUBLIC_FIREBASE_APP_ID,
    messagingSenderId: parsed.data.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  },
};

export function hasFirebaseConfiguration(): boolean {
  const values = env.firebase;
  return Boolean(values.apiKey && values.projectId && values.appId && values.messagingSenderId);
}
