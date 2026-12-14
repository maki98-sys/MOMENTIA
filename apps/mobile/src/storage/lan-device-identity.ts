import * as SecureStore from 'expo-secure-store';
import { randomUUID } from 'expo-crypto';

const KEY = 'momentia.lan.instance-id.v1';

export async function getLanInstanceId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(KEY);
  if (existing && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)) return existing;
  const id = randomUUID();
  await SecureStore.setItemAsync(KEY,id);
  return id;
}
