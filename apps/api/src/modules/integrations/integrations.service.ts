import { z } from 'zod';
import {
  AUTH_MODES,
  INTEGRATION_PROVIDERS,
  INTEGRATION_STATUSES,
  INTERNAL_MOBILE_PUSH_PROVIDER,
  WorkspaceIntegrationModel,
  computeIntegrationCapabilities,
  type AuthMode,
  type IntegrationCapabilities,
  type IntegrationProvider,
  type IntegrationStatus,
  type WorkspaceIntegrationDoc,
} from '../../models/workspace-integration.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import {
  DEFAULT_VAULT_KEY_VERSION,
  decryptSecrets,
  encryptSecrets,
  evaluateIntegrationHealth,
  parseVaultMasterKey,
  redactSecretValues,
  type EncryptedBlob,
  type IntegrationHealthStatus,
} from './vault-crypto.js';

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SECRET_ENTRIES = 50;
const MAX_METADATA_ENTRIES = 50;

export class IntegrationError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'IntegrationError';
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export const IntegrationProviderSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    if (value === INTERNAL_MOBILE_PUSH_PROVIDER) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Provider "${INTERNAL_MOBILE_PUSH_PROVIDER}" is reserved for internal team mobile notifications; use "web_push" for outbound customer VAPID push`,
      });
      return;
    }
    if (!(INTEGRATION_PROVIDERS as readonly string[]).includes(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unsupported integration provider: ${value}`,
      });
    }
  })
  .transform((value) => value as IntegrationProvider);

function makeSafeStringRecordSchema(maxEntries: number, allowEmptyValues: boolean) {
  return z
    .record(z.string(), allowEmptyValues ? z.string().max(4096) : z.string().trim().min(1).max(8192))
    .superRefine((record, ctx) => {
      const keys = Object.keys(record);
      if (keys.length > maxEntries) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Too many keys (maximum ${maxEntries})`,
        });
      }
      for (const key of keys) {
        if (key.trim().length === 0 || key.length > 128) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: 'Key must be between 1 and 128 characters',
          });
        }
        if (FORBIDDEN_RECORD_KEYS.has(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `Forbidden key: ${key}`,
          });
        }
      }
    });
}

export const CreateIntegrationSchema = z
  .object({
    provider: IntegrationProviderSchema,
    authMode: z.enum(AUTH_MODES),
    tier: z.string().trim().min(1).max(64).optional(),
    accountExternalId: z.string().trim().min(1).max(256).optional(),
    accountName: z.string().trim().min(1).max(256).optional(),
    status: z.enum(INTEGRATION_STATUSES).optional(),
    secrets: makeSafeStringRecordSchema(MAX_SECRET_ENTRIES, false).optional(),
    tokenExpiresAt: z.coerce.date().optional(),
    refreshExpiresAt: z.coerce.date().optional(),
    scopes: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
    metadata: makeSafeStringRecordSchema(MAX_METADATA_ENTRIES, true).optional(),
  })
  .superRefine((data, ctx) => {
    const status = data.status ?? 'active';
    const hasSecrets = Boolean(data.secrets && Object.keys(data.secrets).length > 0);
    if (
      status === 'active' &&
      (data.authMode === 'byo_app_credentials' || data.authMode === 'system_user_token') &&
      !hasSecrets
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['secrets'],
        message: `secrets must contain at least one credential when authMode is ${data.authMode}`,
      });
    }
  });
export type CreateIntegrationInput = z.input<typeof CreateIntegrationSchema>;

export const ListIntegrationsQuerySchema = z.object({
  provider: IntegrationProviderSchema.optional(),
});

export interface StoredWorkspaceIntegration {
  id: string;
  workspaceId: string;
  provider: IntegrationProvider;
  authMode: AuthMode;
  isByok: boolean;
  tier?: string;
  accountExternalId?: string;
  accountName?: string;
  status: IntegrationStatus;
  encryptedSecrets?: EncryptedBlob;
  configuredSecretKeys: string[];
  tokenExpiresAt?: Date;
  refreshExpiresAt?: Date;
  scopes: string[];
  healthStatus: IntegrationHealthStatus;
  lastCheckedAt?: Date;
  lastError?: string;
  metadata?: Record<string, string>;
  createdByUserId?: string;
  updatedByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateIntegrationStoreInput {
  workspaceId: string;
  provider: IntegrationProvider;
  authMode: AuthMode;
  isByok: boolean;
  tier?: string;
  accountExternalId?: string;
  accountName?: string;
  status: IntegrationStatus;
  encryptedSecrets?: EncryptedBlob;
  configuredSecretKeys: string[];
  tokenExpiresAt?: Date;
  refreshExpiresAt?: Date;
  scopes: string[];
  healthStatus: IntegrationHealthStatus;
  lastCheckedAt?: Date;
  lastError?: string;
  metadata?: Record<string, string>;
  createdByUserId?: string;
  updatedByUserId?: string;
}

export interface IntegrationStore {
  listByWorkspace(
    workspaceId: string,
    options?: { provider?: IntegrationProvider }
  ): Promise<StoredWorkspaceIntegration[]>;
  findById(workspaceId: string, integrationId: string): Promise<StoredWorkspaceIntegration | null>;
  findByProvider(
    workspaceId: string,
    provider: IntegrationProvider,
    options?: { status?: IntegrationStatus }
  ): Promise<StoredWorkspaceIntegration[]>;
  create(input: CreateIntegrationStoreInput): Promise<StoredWorkspaceIntegration>;
  updateHealth(
    workspaceId: string,
    integrationId: string,
    update: { healthStatus: IntegrationHealthStatus; lastCheckedAt: Date; lastError?: string }
  ): Promise<StoredWorkspaceIntegration | null>;
  deleteById(workspaceId: string, integrationId: string): Promise<boolean>;
}

export interface PublicWorkspaceIntegration {
  id: string;
  workspaceId: string;
  provider: IntegrationProvider;
  authMode: AuthMode;
  isByok: boolean;
  tier?: string;
  accountExternalId?: string;
  accountName?: string;
  status: IntegrationStatus;
  hasSecrets: boolean;
  configuredSecretKeys: string[];
  tokenExpiresAt?: string;
  refreshExpiresAt?: string;
  scopes: string[];
  healthStatus: IntegrationHealthStatus;
  lastCheckedAt?: string;
  lastError?: string;
  capabilities: IntegrationCapabilities;
  metadata?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedProviderCredentials {
  mode: AuthMode;
  isByok: boolean;
  secrets: Record<string, string>;
}

export interface ProviderProbeContext {
  workspaceId: string;
  integrationId: string;
  provider: IntegrationProvider;
  authMode: AuthMode;
  accountExternalId?: string;
  secrets: Record<string, string>;
  tokenExpiresAt?: Date;
  refreshExpiresAt?: Date;
}

export interface ProviderProbeResult {
  ok: boolean;
  error?: string;
}

export type ProviderProbe = (ctx: ProviderProbeContext) => Promise<ProviderProbeResult>;

export interface HealthResult {
  integrationId: string;
  workspaceId: string;
  provider: IntegrationProvider;
  authMode: AuthMode;
  isByok: boolean;
  healthStatus: IntegrationHealthStatus;
  healthy: boolean;
  checkedAt: Date;
  lastError?: string;
  capabilities: IntegrationCapabilities;
}

export type PlatformCredentialsProvider = (
  provider: IntegrationProvider
) => Record<string, string> | null | undefined;

export interface IntegrationsServiceOptions {
  store?: IntegrationStore;
  vaultMasterKey: string;
  getPlatformCredentials?: PlatformCredentialsProvider;
  defaultProbe?: ProviderProbe;
  now?: () => Date;
}

export interface ResolveCredentialsOptions {
  allowPlatformFallback?: boolean;
}

type MappableIntegrationDoc = Omit<WorkspaceIntegrationDoc, 'metadata'> & {
  _id: { toHexString(): string };
  metadata?: Map<string, string> | Record<string, string>;
};

export function buildIntegrationVaultAad(
  keyVersion: number,
  workspaceId: string,
  provider: IntegrationProvider
): string {
  return `${keyVersion}:${workspaceId}:${provider}`;
}

function mapDocMetadata(
  raw: Map<string, string> | Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  const entries = raw instanceof Map ? raw.entries() : Object.entries(raw);
  for (const [key, value] of entries) {
    if (!FORBIDDEN_RECORD_KEYS.has(key) && typeof value === 'string') {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function mapMongoDoc(doc: MappableIntegrationDoc): StoredWorkspaceIntegration {
  const mapped: StoredWorkspaceIntegration = {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    provider: doc.provider,
    authMode: doc.authMode,
    isByok: doc.isByok,
    tier: doc.tier,
    accountExternalId: doc.accountExternalId,
    accountName: doc.accountName,
    status: doc.status,
    configuredSecretKeys: [...(doc.configuredSecretKeys ?? [])],
    tokenExpiresAt: doc.tokenExpiresAt,
    refreshExpiresAt: doc.refreshExpiresAt,
    scopes: [...(doc.scopes ?? [])],
    healthStatus: doc.healthStatus,
    lastCheckedAt: doc.lastCheckedAt,
    lastError: doc.lastError,
    metadata: mapDocMetadata(doc.metadata),
    createdByUserId: doc.createdByUserId?.toHexString(),
    updatedByUserId: doc.updatedByUserId?.toHexString(),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
  if (doc.encryptedSecrets) {
    mapped.encryptedSecrets = {
      ciphertext: doc.encryptedSecrets.ciphertext,
      iv: doc.encryptedSecrets.iv,
      authTag: doc.encryptedSecrets.authTag,
      keyVersion: doc.encryptedSecrets.keyVersion,
    };
  }
  return mapped;
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;
}

export function createMongoIntegrationStore(): IntegrationStore {
  return {
    async listByWorkspace(workspaceId, options) {
      if (!isValidObjectIdValue(workspaceId)) {
        return [];
      }
      const filter: Record<string, unknown> = { workspaceId };
      if (options?.provider) {
        filter.provider = options.provider;
      }
      const docs = await WorkspaceIntegrationModel.find(filter)
        .select('-encryptedSecrets')
        .sort({ createdAt: -1 })
        .lean();
      return docs.map((doc) => mapMongoDoc(doc));
    },

    async findById(workspaceId, integrationId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(integrationId)) {
        return null;
      }
      const doc = await WorkspaceIntegrationModel.findOne({
        workspaceId,
        _id: integrationId,
      })
        .select('+encryptedSecrets')
        .lean();
      return doc ? mapMongoDoc(doc) : null;
    },

    async findByProvider(workspaceId, provider, options) {
      if (!isValidObjectIdValue(workspaceId)) {
        return [];
      }
      const filter: Record<string, unknown> = { workspaceId, provider };
      if (options?.status) {
        filter.status = options.status;
      }
      const docs = await WorkspaceIntegrationModel.find(filter)
        .select('+encryptedSecrets')
        .sort({ updatedAt: -1 })
        .lean();
      return docs.map((doc) => mapMongoDoc(doc));
    },

    async create(input) {
      try {
        const created = await WorkspaceIntegrationModel.create({
          workspaceId: input.workspaceId,
          provider: input.provider,
          authMode: input.authMode,
          isByok: input.isByok,
          tier: input.tier,
          accountExternalId: input.accountExternalId,
          accountName: input.accountName,
          status: input.status,
          encryptedSecrets: input.encryptedSecrets,
          configuredSecretKeys: input.configuredSecretKeys,
          tokenExpiresAt: input.tokenExpiresAt,
          refreshExpiresAt: input.refreshExpiresAt,
          scopes: input.scopes,
          healthStatus: input.healthStatus,
          lastCheckedAt: input.lastCheckedAt,
          lastError: input.lastError,
          metadata: input.metadata,
          createdByUserId: input.createdByUserId,
          updatedByUserId: input.updatedByUserId,
        });
        return mapMongoDoc(created.toObject({ transform: false }) as MappableIntegrationDoc);
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          throw new IntegrationError(
            409,
            'An integration for this provider and account already exists in the workspace'
          );
        }
        throw err;
      }
    },

    async updateHealth(workspaceId, integrationId, update) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(integrationId)) {
        return null;
      }
      const updated = await WorkspaceIntegrationModel.findOneAndUpdate(
        { workspaceId, _id: integrationId },
        {
          $set: {
            healthStatus: update.healthStatus,
            lastCheckedAt: update.lastCheckedAt,
            ...(update.lastError !== undefined ? { lastError: update.lastError } : {}),
          },
          ...(update.lastError === undefined ? { $unset: { lastError: 1 } } : {}),
        },
        { new: true }
      )
        .select('-encryptedSecrets')
        .lean();
      return updated ? mapMongoDoc(updated) : null;
    },

    async deleteById(workspaceId, integrationId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(integrationId)) {
        return false;
      }
      const result = await WorkspaceIntegrationModel.deleteOne({
        workspaceId,
        _id: integrationId,
      });
      return result.deletedCount === 1;
    },
  };
}

/**
 * Strips all encrypted blobs and secret values, exposing only safe metadata for HTTP/client responses.
 */
export function toPublicIntegration(record: StoredWorkspaceIntegration): PublicWorkspaceIntegration {
  const configuredSecretKeys = [...record.configuredSecretKeys].sort();
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    provider: record.provider,
    authMode: record.authMode,
    isByok: record.isByok,
    ...(record.tier !== undefined ? { tier: record.tier } : {}),
    ...(record.accountExternalId !== undefined ? { accountExternalId: record.accountExternalId } : {}),
    ...(record.accountName !== undefined ? { accountName: record.accountName } : {}),
    status: record.status,
    hasSecrets: configuredSecretKeys.length > 0,
    configuredSecretKeys,
    ...(record.tokenExpiresAt ? { tokenExpiresAt: record.tokenExpiresAt.toISOString() } : {}),
    ...(record.refreshExpiresAt ? { refreshExpiresAt: record.refreshExpiresAt.toISOString() } : {}),
    scopes: [...record.scopes],
    healthStatus: record.healthStatus,
    ...(record.lastCheckedAt ? { lastCheckedAt: record.lastCheckedAt.toISOString() } : {}),
    ...(record.lastError !== undefined ? { lastError: record.lastError } : {}),
    capabilities: computeIntegrationCapabilities({
      provider: record.provider,
      authMode: record.authMode,
      tier: record.tier,
    }),
    ...(record.metadata ? { metadata: { ...record.metadata } } : {}),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function defaultDeterministicProbe(ctx: ProviderProbeContext): Promise<ProviderProbeResult> {
  if (Object.keys(ctx.secrets).length === 0) {
    return Promise.resolve({ ok: false, error: 'Integration credentials are not configured' });
  }
  return Promise.resolve({
    ok: false,
    error: `Live health probe is not configured for provider ${ctx.provider}`,
  });
}

function clonePlatformSecrets(
  provider: IntegrationProvider,
  getter?: PlatformCredentialsProvider
): Record<string, string> | null {
  if (!getter) return null;
  const raw = getter(provider);
  if (!raw || typeof raw !== 'object') return null;
  const copy: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!FORBIDDEN_RECORD_KEYS.has(key) && typeof value === 'string' && value.length > 0) {
      copy[key] = value;
    }
  }
  return Object.keys(copy).length > 0 ? copy : null;
}

export class IntegrationsService {
  private readonly store: IntegrationStore;
  private readonly vaultMasterKey: string;
  private readonly getPlatformCredentials?: PlatformCredentialsProvider;
  private readonly defaultProbe: ProviderProbe;
  private readonly now: () => Date;

  constructor(options: IntegrationsServiceOptions) {
    parseVaultMasterKey(options.vaultMasterKey);
    this.store = options.store ?? createMongoIntegrationStore();
    this.vaultMasterKey = options.vaultMasterKey;
    this.getPlatformCredentials = options.getPlatformCredentials;
    this.defaultProbe = options.defaultProbe ?? defaultDeterministicProbe;
    this.now = options.now ?? (() => new Date());
  }

  async listIntegrations(
    workspaceId: string,
    options?: { provider?: IntegrationProvider }
  ): Promise<PublicWorkspaceIntegration[]> {
    const records = await this.store.listByWorkspace(workspaceId, options);
    return records.map(toPublicIntegration);
  }

  async createIntegration(
    workspaceId: string,
    input: CreateIntegrationInput,
    actorUserId?: string
  ): Promise<PublicWorkspaceIntegration> {
    const parsed = CreateIntegrationSchema.parse(input);
    const status: IntegrationStatus = parsed.status ?? 'active';
    const configuredSecretKeys = parsed.secrets ? Object.keys(parsed.secrets).sort() : [];
    const hasTenantSecrets = configuredSecretKeys.length > 0;

    const isByok =
      parsed.authMode === 'byo_app_credentials' ||
      parsed.authMode === 'system_user_token' ||
      (parsed.authMode === 'platform_managed' && hasTenantSecrets);

    const encryptedSecrets =
      hasTenantSecrets && parsed.secrets
        ? encryptSecrets(
            parsed.secrets,
            this.vaultMasterKey,
            buildIntegrationVaultAad(DEFAULT_VAULT_KEY_VERSION, workspaceId, parsed.provider),
            DEFAULT_VAULT_KEY_VERSION
          )
        : undefined;

    const hasPlatformFallback =
      !hasTenantSecrets &&
      parsed.authMode === 'platform_managed' &&
      clonePlatformSecrets(parsed.provider, this.getPlatformCredentials) !== null;

    const initialHealth: IntegrationHealthStatus =
      status === 'disconnected' || (!hasTenantSecrets && !hasPlatformFallback)
        ? 'UNCONFIGURED'
        : 'DEGRADED';

    const stored = await this.store.create({
      workspaceId,
      provider: parsed.provider,
      authMode: parsed.authMode,
      isByok,
      tier: parsed.tier,
      accountExternalId: parsed.accountExternalId,
      accountName: parsed.accountName,
      status,
      encryptedSecrets,
      configuredSecretKeys,
      tokenExpiresAt: parsed.tokenExpiresAt,
      refreshExpiresAt: parsed.refreshExpiresAt,
      scopes: parsed.scopes ?? [],
      healthStatus: initialHealth,
      metadata: parsed.metadata,
      createdByUserId: actorUserId,
      updatedByUserId: actorUserId,
    });

    return toPublicIntegration(stored);
  }

  private resolveRecordCredentials(
    record: StoredWorkspaceIntegration,
    allowPlatformFallback: boolean,
    notConfiguredMessage: string
  ): ResolvedProviderCredentials {
    if (record.encryptedSecrets) {
      let secrets: Record<string, string>;
      try {
        const aad = buildIntegrationVaultAad(
          record.encryptedSecrets.keyVersion,
          record.workspaceId,
          record.provider
        );
        secrets = decryptSecrets(record.encryptedSecrets, this.vaultMasterKey, aad);
      } catch {
        throw new IntegrationError(500, 'Failed to decrypt integration credentials');
      }
      return {
        mode: record.authMode,
        isByok: record.isByok,
        secrets,
      };
    }

    if (record.authMode === 'platform_managed' && allowPlatformFallback) {
      const platformSecrets = clonePlatformSecrets(record.provider, this.getPlatformCredentials);
      if (platformSecrets) {
        return {
          mode: 'platform_managed',
          isByok: false,
          secrets: platformSecrets,
        };
      }
    }

    throw new IntegrationError(503, notConfiguredMessage);
  }

  async resolveCredentialsByIntegrationId(
    workspaceId: string,
    integrationId: string,
    options?: ResolveCredentialsOptions
  ): Promise<ResolvedProviderCredentials> {
    const allowPlatformFallback = options?.allowPlatformFallback ?? true;
    const record = await this.store.findById(workspaceId, integrationId);
    if (!record) {
      throw new IntegrationError(404, 'Integration not found');
    }
    if (record.status !== 'active') {
      throw new IntegrationError(404, `Integration ${integrationId} is not active`);
    }
    return this.resolveRecordCredentials(
      record,
      allowPlatformFallback,
      `Credentials are not configured for integration ${integrationId}`
    );
  }

  async resolveProviderCredentials(
    workspaceId: string,
    provider: IntegrationProvider,
    options?: ResolveCredentialsOptions
  ): Promise<ResolvedProviderCredentials> {
    const allowPlatformFallback = options?.allowPlatformFallback ?? true;
    const allRecords = await this.store.findByProvider(workspaceId, provider);
    const activeRecords = allRecords.filter((rec) => rec.status === 'active');

    // Prefer explicit tenant BYOK overrides over non-BYOK platform_managed records.
    const selected =
      activeRecords.find((rec) => rec.isByok && rec.encryptedSecrets) ??
      activeRecords.find((rec) => rec.encryptedSecrets) ??
      activeRecords.find((rec) => rec.authMode === 'platform_managed');

    if (selected) {
      return this.resolveRecordCredentials(
        selected,
        allowPlatformFallback,
        `Credentials are not configured for integration provider ${provider}`
      );
    }

    // Never silently fall back when the workspace explicitly has a disconnected/non-active record.
    if (allRecords.length > 0 || !allowPlatformFallback) {
      throw new IntegrationError(404, `No active integration found for provider ${provider}`);
    }

    const platformSecrets = clonePlatformSecrets(provider, this.getPlatformCredentials);
    if (!platformSecrets) {
      throw new IntegrationError(404, `No active integration found for provider ${provider}`);
    }

    return {
      mode: 'platform_managed',
      isByok: false,
      secrets: platformSecrets,
    };
  }

  async checkIntegrationHealth(
    workspaceId: string,
    integrationId: string,
    probeFn?: ProviderProbe
  ): Promise<HealthResult> {
    const record = await this.store.findById(workspaceId, integrationId);
    if (!record) {
      throw new IntegrationError(404, 'Integration not found');
    }

    const checkedAt = this.now();
    const capabilities = computeIntegrationCapabilities({
      provider: record.provider,
      authMode: record.authMode,
      tier: record.tier,
    });

    const persistAndReturn = async (
      evaluation: ReturnType<typeof evaluateIntegrationHealth>
    ): Promise<HealthResult> => {
      await this.store.updateHealth(workspaceId, integrationId, {
        healthStatus: evaluation.healthStatus,
        lastCheckedAt: evaluation.checkedAt,
        lastError: evaluation.error,
      });
      return {
        integrationId: record.id,
        workspaceId: record.workspaceId,
        provider: record.provider,
        authMode: record.authMode,
        isByok: record.isByok,
        healthStatus: evaluation.healthStatus,
        healthy: evaluation.healthy,
        checkedAt: evaluation.checkedAt,
        ...(evaluation.error !== undefined ? { lastError: evaluation.error } : {}),
        capabilities,
      };
    };

    if (record.status === 'disconnected') {
      return persistAndReturn(
        evaluateIntegrationHealth({
          status: record.status,
          probeOk: false,
          now: checkedAt,
        })
      );
    }

    let secrets: Record<string, string> | null = null;
    if (record.encryptedSecrets) {
      try {
        const aad = buildIntegrationVaultAad(
          record.encryptedSecrets.keyVersion,
          record.workspaceId,
          record.provider
        );
        secrets = decryptSecrets(record.encryptedSecrets, this.vaultMasterKey, aad);
      } catch {
        return persistAndReturn(
          evaluateIntegrationHealth({
            hasSecrets: true,
            probeOk: false,
            probeError: 'Failed to decrypt integration credentials',
            now: checkedAt,
          })
        );
      }
    } else if (record.authMode === 'platform_managed') {
      secrets = clonePlatformSecrets(record.provider, this.getPlatformCredentials);
    }

    if (!secrets || Object.keys(secrets).length === 0) {
      return persistAndReturn(
        evaluateIntegrationHealth({
          hasSecrets: false,
          probeOk: false,
          now: checkedAt,
        })
      );
    }

    // Short-circuit before calling the external probe if tokens are already expired.
    if (
      (record.tokenExpiresAt instanceof Date && record.tokenExpiresAt.getTime() <= checkedAt.getTime()) ||
      (record.refreshExpiresAt instanceof Date && record.refreshExpiresAt.getTime() <= checkedAt.getTime())
    ) {
      return persistAndReturn(
        evaluateIntegrationHealth({
          hasSecrets: true,
          tokenExpiresAt: record.tokenExpiresAt,
          refreshExpiresAt: record.refreshExpiresAt,
          probeOk: true,
          now: checkedAt,
        })
      );
    }

    const activeProbe = probeFn ?? this.defaultProbe;
    let probeResult: ProviderProbeResult;
    try {
      probeResult = await activeProbe({
        workspaceId: record.workspaceId,
        integrationId: record.id,
        provider: record.provider,
        authMode: record.authMode,
        accountExternalId: record.accountExternalId,
        secrets,
        tokenExpiresAt: record.tokenExpiresAt,
        refreshExpiresAt: record.refreshExpiresAt,
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : 'Provider health probe failed';
      probeResult = {
        ok: false,
        error: redactSecretValues(rawMessage, secrets).slice(0, 1000),
      };
    }

    const sanitizedError = probeResult.error
      ? redactSecretValues(probeResult.error, secrets).slice(0, 1000)
      : undefined;

    return persistAndReturn(
      evaluateIntegrationHealth({
        hasSecrets: true,
        tokenExpiresAt: record.tokenExpiresAt,
        refreshExpiresAt: record.refreshExpiresAt,
        probeOk: probeResult.ok,
        probeError: sanitizedError,
        status: record.status,
        now: checkedAt,
      })
    );
  }

  async deleteIntegration(workspaceId: string, integrationId: string): Promise<{ ok: true; id: string }> {
    const deleted = await this.store.deleteById(workspaceId, integrationId);
    if (!deleted) {
      throw new IntegrationError(404, 'Integration not found');
    }
    return { ok: true, id: integrationId };
  }
}

export interface StandaloneIntegrationDeps {
  store?: IntegrationStore;
  vaultMasterKey?: string;
  getPlatformCredentials?: PlatformCredentialsProvider;
  defaultProbe?: ProviderProbe;
  now?: () => Date;
  allowPlatformFallback?: boolean;
}

/**
 * Resolves decrypted credentials for a workspace provider with dual-mode BYOK override
 * and optional platform-managed fallback.
 */
export async function resolveProviderCredentials(
  workspaceId: string,
  provider: IntegrationProvider,
  deps?: StandaloneIntegrationDeps
): Promise<ResolvedProviderCredentials> {
  const service = new IntegrationsService({
    store: deps?.store,
    vaultMasterKey: deps?.vaultMasterKey ?? process.env.VAULT_MASTER_KEY ?? '',
    getPlatformCredentials: deps?.getPlatformCredentials,
    defaultProbe: deps?.defaultProbe,
    now: deps?.now,
  });
  return service.resolveProviderCredentials(workspaceId, provider, {
    allowPlatformFallback: deps?.allowPlatformFallback,
  });
}

/**
 * Performs a deterministic integration health check (token expiry + injected/default probe)
 * and persists the updated health metadata strictly scoped to the workspace.
 */
export async function checkIntegrationHealth(
  workspaceId: string,
  integrationId: string,
  probeFn?: ProviderProbe,
  deps?: StandaloneIntegrationDeps
): Promise<HealthResult> {
  const service = new IntegrationsService({
    store: deps?.store,
    vaultMasterKey: deps?.vaultMasterKey ?? process.env.VAULT_MASTER_KEY ?? '',
    getPlatformCredentials: deps?.getPlatformCredentials,
    defaultProbe: deps?.defaultProbe,
    now: deps?.now,
  });
  return service.checkIntegrationHealth(workspaceId, integrationId, probeFn);
}
