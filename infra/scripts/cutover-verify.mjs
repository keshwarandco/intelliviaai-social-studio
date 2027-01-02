#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

const REQUIRED_REGIONAL_ENV_KEYS = [
  ['uk-eu', 'MONGODB_URI_UK_EU'],
  ['us-ca', 'MONGODB_URI_US_CA'],
  ['ap-au', 'MONGODB_URI_AP_AU'],
  ['in', 'MONGODB_URI_IN'],
];

const PRODUCTION_WEBHOOK_SECRETS = [
  'RESEND_INBOUND_WEBHOOK_SECRET',
  'META_WEBHOOK_APP_SECRET',
  'STRIPE_SECRET_KEY',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
];

function isValidMongoUri(uri) {
  return typeof uri === 'string' && /^mongodb(\+srv)?:\/\/.+/.test(uri.trim());
}

/**
 * Validates environment and residency invariants before switching traffic from
 * the shared Lightsail node to the dedicated AWS ECS + ElastiCache + Atlas M10+ cluster.
 */
export function validateDedicatedCutoverConfig(rawEnv = process.env) {
  const errors = [];
  const warnings = [];

  const mode = rawEnv.DEPLOYMENT_MODE ?? 'shared';
  const nodeEnv = rawEnv.NODE_ENV ?? 'development';
  if (mode !== 'dedicated') {
    errors.push('DEPLOYMENT_MODE must be "dedicated" for dedicated AWS cluster cutover');
  }
  if (nodeEnv !== 'production') {
    errors.push('NODE_ENV must be "production"');
  }

  const jwtSecret = rawEnv.JWT_SECRET?.trim() ?? '';
  if (jwtSecret.length < 32) {
    errors.push('JWT_SECRET must be at least 32 characters');
  }

  const vaultKey = rawEnv.VAULT_MASTER_KEY?.trim() ?? '';
  if (!/^[0-9a-fA-F]{64}$/.test(vaultKey)) {
    errors.push('VAULT_MASTER_KEY must be a 64-character hex string');
  }

  if (!isValidMongoUri(rawEnv.MONGODB_URI)) {
    errors.push('MONGODB_URI must be a valid mongodb:// or mongodb+srv:// connection string');
  }

  const redisUrl = rawEnv.REDIS_URL?.trim() ?? '';
  if (!/^rediss?:\/\/.+/.test(redisUrl)) {
    errors.push('REDIS_URL must start with redis:// or rediss://');
  } else if (nodeEnv === 'production' && !redisUrl.startsWith('rediss://')) {
    warnings.push('Prefer TLS rediss:// for production ElastiCache / managed Redis');
  }

  const concurrency = Number(rawEnv.WORKER_CONCURRENCY ?? 8);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
    errors.push('WORKER_CONCURRENCY must be an integer between 1 and 64');
  }

  const strictResidency = rawEnv.DATA_REGION_STRICT === 'true';
  if (strictResidency) {
    for (const [region, envKey] of REQUIRED_REGIONAL_ENV_KEYS) {
      if (!isValidMongoUri(rawEnv[envKey])) {
        errors.push(`Missing regional MongoDB URI ${envKey} for region "${region}"`);
      }
    }
  } else {
    warnings.push('DATA_REGION_STRICT is not true; workspaces will fall back to default MONGODB_URI');
  }

  for (const key of PRODUCTION_WEBHOOK_SECRETS) {
    if (!rawEnv[key]?.trim()) {
      errors.push(`Missing required production billing/webhook credential: ${key}`);
    }
  }

  return {
    ok: errors.length === 0,
    mode,
    strictResidency,
    errors,
    warnings,
  };
}

function isMainEntrypoint() {
  const entry = process.argv[1];
  return Boolean(entry && import.meta.url === pathToFileURL(entry).href);
}

if (isMainEntrypoint()) {
  const result = validateDedicatedCutoverConfig(process.env);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
