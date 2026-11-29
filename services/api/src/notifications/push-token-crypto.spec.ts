import { decryptPushToken, encryptPushToken } from './push-token-crypto';

describe('push token encryption', () => {
  const originalKey = process.env.PUSH_TOKEN_ENCRYPTION_KEY;
  const validKey = Buffer.alloc(32, 7).toString('base64');

  beforeEach(() => {
    process.env.PUSH_TOKEN_ENCRYPTION_KEY = validKey;
  });

  afterAll(() => {
    if (originalKey === undefined) delete process.env.PUSH_TOKEN_ENCRYPTION_KEY;
    else process.env.PUSH_TOKEN_ENCRYPTION_KEY = originalKey;
  });

  it('encrypts and decrypts a token using an authenticated versioned envelope', () => {
    const encrypted = encryptPushToken('ExponentPushToken[abcdefghijklmnop]');
    expect(encrypted.split('.')).toHaveLength(4);
    expect(encrypted).not.toContain('ExponentPushToken');
    expect(decryptPushToken(encrypted)).toBe('ExponentPushToken[abcdefghijklmnop]');
  });

  it('uses a fresh nonce for each encryption', () => {
    const first = encryptPushToken('same-token');
    const second = encryptPushToken('same-token');
    expect(first).not.toBe(second);
    expect(decryptPushToken(first)).toBe('same-token');
    expect(decryptPushToken(second)).toBe('same-token');
  });

  it.each([
    '',
    'v2.a.b.c',
    'v1.a.b.c.extra',
    'v1..b.c',
    'v1.a.b.',
    'v1***.a.b.c',
    'v1.AA.AA.AA',
  ])('rejects malformed ciphertext envelope %s', value => {
    expect(() => decryptPushToken(value)).toThrow('PUSH_TOKEN_CIPHERTEXT_INVALID');
  });

  it('rejects ciphertext tampering', () => {
    const parts = encryptPushToken('secret-token').split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptPushToken(parts.join('.'))).toThrow();
  });

  it('rejects missing and malformed encryption keys', () => {
    delete process.env.PUSH_TOKEN_ENCRYPTION_KEY;
    expect(() => encryptPushToken('token')).toThrow('PUSH_TOKEN_ENCRYPTION_KEY_NOT_CONFIGURED');
    process.env.PUSH_TOKEN_ENCRYPTION_KEY = 'not-base64!';
    expect(() => encryptPushToken('token')).toThrow('PUSH_TOKEN_ENCRYPTION_KEY_INVALID');
    process.env.PUSH_TOKEN_ENCRYPTION_KEY = Buffer.alloc(16).toString('base64');
    expect(() => encryptPushToken('token')).toThrow('PUSH_TOKEN_ENCRYPTION_KEY_INVALID');
  });

  it.each(['', 'x'.repeat(2049)])('rejects invalid plaintext token input', token => {
    expect(() => encryptPushToken(token)).toThrow('PUSH_TOKEN_PLAINTEXT_INVALID');
  });
});
