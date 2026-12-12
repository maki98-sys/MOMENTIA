import * as Joi from 'joi';

export const environmentSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'staging', 'production').default('development'),
  PORT: Joi.number().port().default(3000),
  DATABASE_URL: Joi.string().uri({ scheme: ['postgres', 'postgresql'] }).required(),
  DATABASE_SSL: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().valid(true).required(),
    otherwise: Joi.boolean().truthy('true').falsy('false').default(false),
  }),
  DATABASE_POOL_MAX: Joi.number().integer().min(1).max(50).default(10),
  DATABASE_STATEMENT_TIMEOUT_MS: Joi.number().integer().min(1000).max(180000).default(60000),
  DATABASE_QUERY_TIMEOUT_MS: Joi.number().integer().min(1000).max(240000).default(65000),
  DATABASE_IDLE_TRANSACTION_TIMEOUT_MS: Joi.number().integer().min(1000).max(300000).default(30000),
  CORS_ORIGINS: Joi.string().allow('').default(''),
  METRICS_BEARER_TOKEN: Joi.when('NODE_ENV', { is: 'production', then: Joi.string().min(32).required(), otherwise: Joi.string().min(32) }),
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().uri({ scheme: ['https'] }),
    otherwise: Joi.string().uri({ scheme: ['http', 'https'] }),
  }),
  MOMENTIA_MODERATOR_USER_IDS: Joi.string().allow('').default('').custom((value, helpers) => {
    const ids = value.split(',').map((entry: string) => entry.trim()).filter(Boolean);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    return ids.every((id: string) => uuid.test(id)) ? value : helpers.error('any.invalid');
  }),
  MEDIA_WORKER_TOKEN: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(32),
  }),
  ACCOUNT_DELETION_WORKER_TOKEN: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(32),
  }),
  AUTH_SESSION_WORKER_TOKEN: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(32),
  }),
  MEDIA_STORAGE_PROVIDER: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().valid('s3').required(),
    otherwise: Joi.string().valid('local', 's3').default('local'),
  }),
  MEDIA_UPLOAD_STAGING_MAX_CONCURRENT: Joi.number().integer().min(1).max(32).default(4),
  MEDIA_READ_STREAM_MAX_CONCURRENT: Joi.number().integer().min(1).max(8).default(3),
  MEDIA_UPLOAD_ASSEMBLY_MAX_CONCURRENT: Joi.number().integer().min(1).max(8).default(2),
  MEDIA_S3_BUCKET: Joi.when('MEDIA_STORAGE_PROVIDER',{is:'s3',then:Joi.string().min(3).required(),otherwise:Joi.string().allow('')}),
  MEDIA_S3_REGION: Joi.string().min(1).default('us-east-1'),
  MEDIA_S3_ENDPOINT: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().uri({scheme:['https']}).allow(''),
    otherwise: Joi.string().uri({scheme:['http','https']}).allow(''),
  }),
  MEDIA_S3_ACCESS_KEY_ID: Joi.string().min(1).allow(''),
  MEDIA_S3_SECRET_ACCESS_KEY: Joi.string().min(1).allow(''),
  MEDIA_S3_FORCE_PATH_STYLE: Joi.boolean().truthy('true').falsy('false').default(false),
  NOTIFICATION_WORKER_TOKEN: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(32),
  }),
  EVENTS_WORKER_TOKEN: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(32),
  }),
  AUDIO_WORKER_TOKEN: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(32),
  }),
  BILLING_WORKER_TOKEN: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(32),
  }),
  PUSH_TOKEN_ENCRYPTION_KEY: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().base64().custom((value, helpers) => Buffer.from(value, 'base64').length === 32 ? value : helpers.error('any.invalid')).required(),
    otherwise: Joi.string().base64().custom((value, helpers) => Buffer.from(value, 'base64').length === 32 ? value : helpers.error('any.invalid')),
  }),
  AUDIO_REDIS_URL: Joi.string().uri({ scheme: ['redis', 'rediss'] }),
  FIREBASE_PROJECT_ID: Joi.string().pattern(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
  OIDC_ISSUER: Joi.string().uri({ scheme: ['https'] }),
  OIDC_AUDIENCE: Joi.string().min(1),
  OIDC_JWKS_URI: Joi.string().uri({ scheme: ['https'] }),
  MOMENTIA_SESSION_SECRET: Joi.string().min(32).required(),
}).and('OIDC_ISSUER', 'OIDC_AUDIENCE', 'OIDC_JWKS_URI')
  .nand('FIREBASE_PROJECT_ID', 'OIDC_ISSUER')
  .and('MEDIA_S3_ACCESS_KEY_ID', 'MEDIA_S3_SECRET_ACCESS_KEY')
  .custom((value, helpers) => {
    if (value.NODE_ENV === 'production' && !value.FIREBASE_PROJECT_ID && !value.OIDC_ISSUER) {
      return helpers.error('object.missing');
    }
    return value;
  })
  .messages({
    'object.and': 'OIDC_ISSUER, OIDC_AUDIENCE and OIDC_JWKS_URI must be configured together.',
    'object.nand': 'Configure either FIREBASE_PROJECT_ID or the generic OIDC settings, not both.',
    'object.missing': 'Production requires FIREBASE_PROJECT_ID or a complete OIDC issuer/audience/JWKS configuration.',
  });
