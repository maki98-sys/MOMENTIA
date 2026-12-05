import { z } from 'zod';

const EnvSchema = z.object({
  EXPO_PUBLIC_API_URL: z.string().url().default('http://localhost:3000/api/v1'),
  EXPO_PUBLIC_FIREBASE_API_KEY: z.string().min(1).optional(),
  EXPO_PUBLIC_EAS_PROJECT_ID: z.string().uuid().optional(),
  EXPO_PUBLIC_GUEST_WEB_URL: z.string().url().optional(),
});

const parsed = EnvSchema.safeParse({
  EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
  EXPO_PUBLIC_FIREBASE_API_KEY: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  EXPO_PUBLIC_EAS_PROJECT_ID: process.env.EXPO_PUBLIC_EAS_PROJECT_ID,
  EXPO_PUBLIC_GUEST_WEB_URL: process.env.EXPO_PUBLIC_GUEST_WEB_URL,
});

if (!parsed.success) {
  throw new Error('MOMENTIA mobile environment is invalid.');
}

export const env = {
  apiUrl: parsed.data.EXPO_PUBLIC_API_URL.replace(/\/$/, ''),
  firebaseApiKey: parsed.data.EXPO_PUBLIC_FIREBASE_API_KEY,
  easProjectId: parsed.data.EXPO_PUBLIC_EAS_PROJECT_ID,
  guestWebUrl: parsed.data.EXPO_PUBLIC_GUEST_WEB_URL?.replace(/\/+$/, ''),
};
