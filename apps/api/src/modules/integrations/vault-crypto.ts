import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const VAULT_ALGORITHM = 'aes-256-gcm' as const;
export const VAULT_IV_LENGTH_BYTES = 12;
export const VAULT_AUTH_TAG_LENGTH_BYTES = 16;
export const DEFAULT_VAULT_KEY_VERSION = 1;

const MASTER_KEY_HEX_REGEX = /^[0-9a-fA-F]{64}$/;
const HEX_EVEN_REGEX = /^(?:[0-9a-fA-F]{2})+$/;
const FORBIDDEN_SECRET_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface EncryptedBlob {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

export const INTEGRATION_HEALTH_STATUSES = [
  'HEALTHY',
  'TOKEN_EXPIRED',
  'REFRESH_REQUIRED',
  'DEGRADED',
  'UNHEALTHY',
  'UNCONFIGURED',
] as const;
export type IntegrationHealthStatus = (typeof INTEGRATION_HEALTH_STATUSES)[number];

export interface EvaluateIntegrationHealthInput {
  hasSecrets?: boolean;
  tokenExpiresAt?: Date | null;
  refreshExpiresAt?: Date | null;
  probeOk: boolean;
  probeError?: string;
  status?: 'active' | 'disconnected' | 'error' | 'pending_review';
  now?: Date;
}

export interface HealthEvaluation {
  healthStatus: IntegrationHealthStatus;
  healthy: boolean;
  checkedAt: Date;
  error?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function toAadBuffer(aad?: string | Buffer): Buffer | undefined {
  if (aad === undefined) {
    return undefined;
  }
  if (Buffer.isBuffer(aad)) {
    return aad.length > 0 ? aad : undefined;
  }
  if (typeof aad === 'string') {
    return aad.length > 0 ? Buffer.from(aad, 'utf8') : undefined;
  }
  throw new Error('Vault AAD must be a string or Buffer');
}

export function parseVaultMasterKey(hexMasterKey: string): Buffer {
  if (typeof hexMasterKey !== 'string' || !MASTER_KEY_HEX_REGEX.test(hexMasterKey)) {
    throw new Error('VAULT_MASTER_KEY must be a 64-character hex string (32 bytes)');
  }
  return Buffer.from(hexMasterKey, 'hex');
}

function normalizeSecretsPayload(payload: unknown): Record<string, string> {
  if (!isPlainObject(payload)) {
    throw new Error('Integration secrets payload must be a plain object');
  }
  const normalized: Record<string, string> = {};
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_SECRET_KEYS.has(key)) {
      throw new Error(`Forbidden secret key: ${key}`);
    }
    const value = payload[key];
    if (typeof value !== 'string') {
      throw new Error(`Secret value for key "${key}" must be a string`);
    }
    normalized[key] = value;
  }
  return normalized;
}

/**
 * Encrypts a flat string-map of provider secrets using AES-256-GCM with a random 12-byte IV
 * and optional Additional Authenticated Data (AAD) to prevent ciphertext transplantation.
 */
export function encryptSecrets(
  payload: Record<string, string>,
  hexMasterKey: string,
  aad?: string | Buffer,
  keyVersion: number = DEFAULT_VAULT_KEY_VERSION
): EncryptedBlob {
  const key = parseVaultMasterKey(hexMasterKey);
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new Error('Vault keyVersion must be a positive integer');
  }

  const normalized = normalizeSecretsPayload(payload);
  const aadBuffer = toAadBuffer(aad);
  const iv = randomBytes(VAULT_IV_LENGTH_BYTES);
  const cipher = createCipheriv(VAULT_ALGORITHM, key, iv, {
    authTagLength: VAULT_AUTH_TAG_LENGTH_BYTES,
  });
  if (aadBuffer) {
    cipher.setAAD(aadBuffer);
  }

  const plaintext = Buffer.from(JSON.stringify(normalized), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('hex'),
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex'),
    keyVersion,
  };
}

/**
 * Decrypts an AES-256-GCM EncryptedBlob and strictly verifies its authentication tag and optional AAD.
 */
export function decryptSecrets(
  blob: EncryptedBlob,
  hexMasterKey: string,
  aad?: string | Buffer
): Record<string, string> {
  const key = parseVaultMasterKey(hexMasterKey);

  if (!isPlainObject(blob)) {
    throw new Error('EncryptedBlob must be a plain object');
  }
  if (typeof blob.keyVersion !== 'number' || !Number.isInteger(blob.keyVersion) || blob.keyVersion < 1) {
    throw new Error('EncryptedBlob keyVersion must be a positive integer');
  }
  if (typeof blob.ciphertext !== 'string' || !HEX_EVEN_REGEX.test(blob.ciphertext)) {
    throw new Error('EncryptedBlob ciphertext must be a non-empty even-length hex string');
  }
  if (
    typeof blob.iv !== 'string' ||
    !HEX_EVEN_REGEX.test(blob.iv) ||
    blob.iv.length !== VAULT_IV_LENGTH_BYTES * 2
  ) {
    throw new Error(`EncryptedBlob iv must be a ${VAULT_IV_LENGTH_BYTES}-byte hex string`);
  }
  if (
    typeof blob.authTag !== 'string' ||
    !HEX_EVEN_REGEX.test(blob.authTag) ||
    blob.authTag.length !== VAULT_AUTH_TAG_LENGTH_BYTES * 2
  ) {
    throw new Error(`EncryptedBlob authTag must be a ${VAULT_AUTH_TAG_LENGTH_BYTES}-byte hex string`);
  }

  const aadBuffer = toAadBuffer(aad);
  const decipher = createDecipheriv(VAULT_ALGORITHM, key, Buffer.from(blob.iv, 'hex'), {
    authTagLength: VAULT_AUTH_TAG_LENGTH_BYTES,
  });
  if (aadBuffer) {
    decipher.setAAD(aadBuffer);
  }
  decipher.setAuthTag(Buffer.from(blob.authTag, 'hex'));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, 'hex')),
    decipher.final(),
  ]).toString('utf8');

  const parsed: unknown = JSON.parse(decrypted);
  return normalizeSecretsPayload(parsed);
}

/**
 * Redacts deduplicated known secret values (length >= 4) sorted longest-first so shorter
 * embedded substrings never leak trailing characters of longer tokens.
 */
export function redactSecretValues(message: string, secrets: Record<string, string>): string {
  const uniqueSecrets = Array.from(
    new Set(Object.values(secrets).filter((value) => typeof value === 'string' && value.length >= 4))
  ).sort((a, b) => b.length - a.length);

  let sanitized = message;
  for (const value of uniqueSecrets) {
    sanitized = sanitized.split(value).join('[REDACTED]');
  }
  return sanitized;
}

/**
 * Deterministically evaluates integration health from credentials, token expiry, and a real probe result.
 * Never uses randomness.
 */
export function evaluateIntegrationHealth(input: EvaluateIntegrationHealthInput): HealthEvaluation {
  const checkedAt = input.now ?? new Date();
  const nowMs = checkedAt.getTime();

  if (input.hasSecrets === false) {
    return {
      healthStatus: 'UNCONFIGURED',
      healthy: false,
      checkedAt,
      error: input.probeError ?? 'Integration credentials are not configured',
    };
  }

  if (input.status === 'disconnected') {
    return {
      healthStatus: 'UNCONFIGURED',
      healthy: false,
      checkedAt,
      error: input.probeError ?? 'Integration is disconnected',
    };
  }

  if (input.tokenExpiresAt instanceof Date) {
    const expiresMs = input.tokenExpiresAt.getTime();
    if (Number.isNaN(expiresMs)) {
      return {
        healthStatus: 'DEGRADED',
        healthy: false,
        checkedAt,
        error: input.probeError ?? 'Invalid token expiry timestamp',
      };
    }
    if (expiresMs <= nowMs) {
      return {
        healthStatus: 'TOKEN_EXPIRED',
        healthy: false,
        checkedAt,
        error: input.probeError ?? 'Access token has expired',
      };
    }
  }

  if (input.refreshExpiresAt instanceof Date) {
    const refreshExpiresMs = input.refreshExpiresAt.getTime();
    if (Number.isNaN(refreshExpiresMs)) {
      return {
        healthStatus: 'DEGRADED',
        healthy: false,
        checkedAt,
        error: input.probeError ?? 'Invalid refresh token expiry timestamp',
      };
    }
    if (refreshExpiresMs <= nowMs) {
      return {
        healthStatus: 'REFRESH_REQUIRED',
        healthy: false,
        checkedAt,
        error: input.probeError ?? 'Refresh token has expired; re-authentication required',
      };
    }
  }

  if (!input.probeOk) {
    return {
      healthStatus: 'UNHEALTHY',
      healthy: false,
      checkedAt,
      error: input.probeError ?? 'Provider health probe failed',
    };
  }

  return {
    healthStatus: 'HEALTHY',
    healthy: true,
    checkedAt,
  };
}
