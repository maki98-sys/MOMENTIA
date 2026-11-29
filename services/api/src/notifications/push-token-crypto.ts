import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function decodeBase64(value: string, code: string): Buffer {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error(code);
  const decoded = Buffer.from(value, 'base64');
  if (decoded.toString('base64') !== value) throw new Error(code);
  return decoded;
}

function decodeBase64Url(value: string, code: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(code);
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.toString('base64url') !== value) throw new Error(code);
  return decoded;
}

function keyFromEnvironment() {
  const encoded = process.env.PUSH_TOKEN_ENCRYPTION_KEY;
  if (!encoded) throw new Error('PUSH_TOKEN_ENCRYPTION_KEY_NOT_CONFIGURED');
  const key = decodeBase64(encoded, 'PUSH_TOKEN_ENCRYPTION_KEY_INVALID');
  if (key.length !== 32) throw new Error('PUSH_TOKEN_ENCRYPTION_KEY_INVALID');
  return key;
}

export function encryptPushToken(token: string): string {
  if (typeof token !== 'string' || token.length === 0 || Buffer.byteLength(token, 'utf8') > 2048) {
    throw new Error('PUSH_TOKEN_PLAINTEXT_INVALID');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFromEnvironment(), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join('.');
}

export function decryptPushToken(value: string): string {
  if (typeof value !== 'string') throw new Error('PUSH_TOKEN_CIPHERTEXT_INVALID');
  const parts = value.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('PUSH_TOKEN_CIPHERTEXT_INVALID');
  const iv = decodeBase64Url(parts[1], 'PUSH_TOKEN_CIPHERTEXT_INVALID');
  const tag = decodeBase64Url(parts[2], 'PUSH_TOKEN_CIPHERTEXT_INVALID');
  const encrypted = decodeBase64Url(parts[3], 'PUSH_TOKEN_CIPHERTEXT_INVALID');
  if (iv.length !== 12 || tag.length !== 16 || encrypted.length === 0 || encrypted.length > 2048) {
    throw new Error('PUSH_TOKEN_CIPHERTEXT_INVALID');
  }
  const decipher = createDecipheriv('aes-256-gcm', keyFromEnvironment(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}
