import { environmentSchema } from './env.validation';

const database = 'postgresql://momentia:local@localhost:5432/momentia';

describe('environmentSchema', () => {
  it('requires a valid PostgreSQL connection string', () => {
    expect(environmentSchema.validate({ DATABASE_URL: 'not-a-url' }).error).toBeDefined();
  });

  it('applies safe development defaults', () => {
    const result = environmentSchema.validate({ DATABASE_URL: database, MOMENTIA_SESSION_SECRET: 's'.repeat(32) });
    expect(result.error).toBeUndefined();
    expect(result.value.NODE_ENV).toBe('development');
    expect(result.value.PORT).toBe(3000);
    expect(result.value.DATABASE_POOL_MAX).toBe(10);
    expect(result.value.DATABASE_SSL).toBe(false);
    expect(result.value.MEDIA_STORAGE_PROVIDER).toBe('local');
    expect(result.value.MOMENTIA_SESSION_SECRET).toBe('s'.repeat(32));
  });

  it('applies bounded defaults and rejects unsafe media staging concurrency', () => {
    const base = {
      DATABASE_URL: database,
      MOMENTIA_SESSION_SECRET: 's'.repeat(32),
    };
    const defaults = environmentSchema.validate(base);
    expect(defaults.error).toBeUndefined();
    expect(defaults.value.MEDIA_UPLOAD_STAGING_MAX_CONCURRENT).toBe(4);
    expect(defaults.value.MEDIA_UPLOAD_ASSEMBLY_MAX_CONCURRENT).toBe(2);
    expect(environmentSchema.validate({ ...base, MEDIA_UPLOAD_STAGING_MAX_CONCURRENT: 33 }).error).toBeDefined();
    expect(environmentSchema.validate({ ...base, MEDIA_UPLOAD_ASSEMBLY_MAX_CONCURRENT: 0 }).error).toBeDefined();
  });

  it('requires a strong session secret', () => {
    expect(environmentSchema.validate({ DATABASE_URL: database }).error).toBeDefined();
    expect(environmentSchema.validate({ DATABASE_URL: database, MOMENTIA_SESSION_SECRET: 'short' }).error).toBeDefined();
  });

  it('rejects unsupported runtime environments', () => {
    expect(environmentSchema.validate({ NODE_ENV: 'production-ish', DATABASE_URL: database }).error).toBeDefined();
  });

  it('requires OIDC settings to be supplied as a complete set', () => {
    expect(environmentSchema.validate({
      DATABASE_URL: database,
      MOMENTIA_SESSION_SECRET: 's'.repeat(32),
      OIDC_ISSUER: 'https://id.example.test/',
    }).error).toBeDefined();
  });

  it('accepts a Firebase project ID without requiring generic OIDC settings', () => {
    const result = environmentSchema.validate({
      DATABASE_URL: database,
      MOMENTIA_SESSION_SECRET: 's'.repeat(32),
      FIREBASE_PROJECT_ID: 'momentia-dev-12345',
    });
    expect(result.error).toBeUndefined();
    expect(result.value.FIREBASE_PROJECT_ID).toBe('momentia-dev-12345');
  });

  it('rejects malformed Firebase project IDs and mixed provider configuration', () => {
    const base = { DATABASE_URL: database, MOMENTIA_SESSION_SECRET: 's'.repeat(32) };
    expect(environmentSchema.validate({ ...base, FIREBASE_PROJECT_ID: 'bad' }).error).toBeDefined();
    expect(environmentSchema.validate({
      ...base, FIREBASE_PROJECT_ID: 'momentia-dev-12345',
      OIDC_ISSUER: 'https://id.example.test/', OIDC_AUDIENCE: 'api',
      OIDC_JWKS_URI: 'https://id.example.test/jwks',
    }).error).toBeDefined();
  });

  it('rejects an HTTP JWKS endpoint', () => {
    const result = environmentSchema.validate({
      DATABASE_URL: database,
      MOMENTIA_SESSION_SECRET: 's'.repeat(32),
      OIDC_ISSUER: 'https://id.example.test/',
      OIDC_AUDIENCE: 'momentia-api',
      OIDC_JWKS_URI: 'http://id.example.test/.well-known/jwks.json',
    });
    expect(result.error).toBeDefined();
  });

  it('accepts a complete OIDC configuration', () => {
    const result = environmentSchema.validate({
      DATABASE_URL: database,
      MOMENTIA_SESSION_SECRET: 's'.repeat(32),
      OIDC_ISSUER: 'https://id.example.test/',
      OIDC_AUDIENCE: 'momentia-api',
      OIDC_JWKS_URI: 'https://id.example.test/.well-known/jwks.json',
    });
    expect(result.error).toBeUndefined();
  });

  it('requires a production identity provider, database TLS and durable S3 storage', () => {
    const base = {
      NODE_ENV: 'production',
      DATABASE_URL: database,
      DATABASE_SSL: true,
      MEDIA_STORAGE_PROVIDER: 's3',
      MEDIA_S3_BUCKET: 'momentia-prod-media',
      FIREBASE_PROJECT_ID: 'momentia-prod-12345',
      MOMENTIA_SESSION_SECRET: 's'.repeat(32),
      MEDIA_WORKER_TOKEN: 'm'.repeat(32),
      ACCOUNT_DELETION_WORKER_TOKEN: 'd'.repeat(32),
      AUTH_SESSION_WORKER_TOKEN: 'a'.repeat(32),
      NOTIFICATION_WORKER_TOKEN: 'n'.repeat(32),
      EVENTS_WORKER_TOKEN: 'e'.repeat(32),
      AUDIO_WORKER_TOKEN: 'u'.repeat(32),
      BILLING_WORKER_TOKEN: 'b'.repeat(32),
      METRICS_BEARER_TOKEN: 't'.repeat(32),
      PUSH_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    };
    expect(environmentSchema.validate(base).error).toBeUndefined();

    expect(environmentSchema.validate({ ...base, FIREBASE_PROJECT_ID: undefined }).error).toBeDefined();
    expect(environmentSchema.validate({ ...base, DATABASE_SSL: false }).error).toBeDefined();
    expect(environmentSchema.validate({ ...base, MEDIA_STORAGE_PROVIDER: 'local' }).error).toBeDefined();

    const oidc = {
      ...base,
      FIREBASE_PROJECT_ID: undefined,
      OIDC_ISSUER: 'https://id.example.test/',
      OIDC_AUDIENCE: 'momentia-api',
      OIDC_JWKS_URI: 'https://id.example.test/.well-known/jwks.json',
    };
    expect(environmentSchema.validate(oidc).error).toBeUndefined();
  });

  it('requires every internal worker secret and push-token encryption key in production', () => {
    const base = {
      NODE_ENV: 'production',
      DATABASE_URL: database,
      DATABASE_SSL: true,
      MEDIA_STORAGE_PROVIDER: 's3',
      MEDIA_S3_BUCKET: 'momentia-prod-media',
      FIREBASE_PROJECT_ID: 'momentia-prod-12345',
      MOMENTIA_SESSION_SECRET: 's'.repeat(32),
      MEDIA_WORKER_TOKEN: 'm'.repeat(32),
      ACCOUNT_DELETION_WORKER_TOKEN: 'd'.repeat(32),
      AUTH_SESSION_WORKER_TOKEN: 'a'.repeat(32),
      NOTIFICATION_WORKER_TOKEN: 'n'.repeat(32),
      EVENTS_WORKER_TOKEN: 'e'.repeat(32),
      AUDIO_WORKER_TOKEN: 'u'.repeat(32),
      BILLING_WORKER_TOKEN: 'b'.repeat(32),
      METRICS_BEARER_TOKEN: 't'.repeat(32),
      PUSH_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    };
    expect(environmentSchema.validate(base).error).toBeUndefined();

    for (const key of [
      'MEDIA_WORKER_TOKEN',
      'ACCOUNT_DELETION_WORKER_TOKEN',
      'AUTH_SESSION_WORKER_TOKEN',
      'NOTIFICATION_WORKER_TOKEN',
      'EVENTS_WORKER_TOKEN',
      'AUDIO_WORKER_TOKEN',
      'BILLING_WORKER_TOKEN',
      'METRICS_BEARER_TOKEN',
      'PUSH_TOKEN_ENCRYPTION_KEY',
    ]) {
      const incomplete = { ...base };
      delete (incomplete as Record<string, unknown>)[key];
      expect(environmentSchema.validate(incomplete).error).toBeDefined();
    }
  });

  it('rejects a weak media worker token when supplied', () => {
    const result = environmentSchema.validate({
      DATABASE_URL: database,
      MOMENTIA_SESSION_SECRET: 's'.repeat(32),
      MEDIA_WORKER_TOKEN: 'short',
    });
    expect(result.error).toBeDefined();
  });
});
