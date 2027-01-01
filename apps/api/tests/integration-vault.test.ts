import { describe, it, expect, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {
  encryptSecrets,
  decryptSecrets,
  evaluateIntegrationHealth,
  redactSecretValues,
} from '../src/modules/integrations/vault-crypto.js';
import {
  AUTH_MODES,
  INTEGRATION_PROVIDERS,
  INTERNAL_MOBILE_PUSH_PROVIDER,
  WorkspaceIntegrationModel,
  computeIntegrationCapabilities,
} from '../src/models/workspace-integration.model.js';
import {
  IntegrationsService,
  IntegrationError,
  resolveProviderCredentials,
  checkIntegrationHealth,
  type IntegrationStore,
  type StoredWorkspaceIntegration,
} from '../src/modules/integrations/integrations.service.js';
import { registerIntegrationRoutes } from '../src/modules/integrations/integrations.routes.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { configureAuthGuard, signAccessToken } from '../src/plugins/auth-guard.js';
import { createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';
import { getRegulationProfile } from '@intellivia/shared';

const MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const WRONG_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

function createInMemoryIntegrationStore(): IntegrationStore & {
  records: Map<string, StoredWorkspaceIntegration>;
} {
  const records = new Map<string, StoredWorkspaceIntegration>();

  return {
    records,

    async listByWorkspace(workspaceId, options) {
      const results: StoredWorkspaceIntegration[] = [];
      for (const rec of records.values()) {
        if (rec.workspaceId !== workspaceId) continue;
        if (options?.provider && rec.provider !== options.provider) continue;
        const { encryptedSecrets: _omitted, ...withoutSecrets } = rec;
        void _omitted;
        results.push({ ...withoutSecrets });
      }
      return results;
    },

    async findById(workspaceId, integrationId) {
      const rec = records.get(integrationId);
      if (!rec || rec.workspaceId !== workspaceId) return null;
      return { ...rec };
    },

    async findByProvider(workspaceId, provider, options) {
      const results: StoredWorkspaceIntegration[] = [];
      for (const rec of records.values()) {
        if (rec.workspaceId !== workspaceId || rec.provider !== provider) continue;
        if (options?.status && rec.status !== options.status) continue;
        results.push({ ...rec });
      }
      return results;
    },

    async create(input) {
      if (input.accountExternalId) {
        for (const existing of records.values()) {
          if (
            existing.workspaceId === input.workspaceId &&
            existing.provider === input.provider &&
            existing.accountExternalId === input.accountExternalId
          ) {
            throw new IntegrationError(
              409,
              'An integration for this provider and account already exists in the workspace'
            );
          }
        }
      }
      const id = new mongoose.Types.ObjectId().toHexString();
      const now = new Date();
      const stored: StoredWorkspaceIntegration = {
        id,
        workspaceId: input.workspaceId,
        provider: input.provider,
        authMode: input.authMode,
        isByok: input.isByok,
        tier: input.tier,
        accountExternalId: input.accountExternalId,
        accountName: input.accountName,
        status: input.status,
        encryptedSecrets: input.encryptedSecrets,
        configuredSecretKeys: [...input.configuredSecretKeys],
        tokenExpiresAt: input.tokenExpiresAt,
        refreshExpiresAt: input.refreshExpiresAt,
        scopes: [...input.scopes],
        healthStatus: input.healthStatus,
        lastCheckedAt: input.lastCheckedAt,
        lastError: input.lastError,
        metadata: input.metadata ? { ...input.metadata } : undefined,
        createdByUserId: input.createdByUserId,
        updatedByUserId: input.updatedByUserId,
        createdAt: now,
        updatedAt: now,
      };
      records.set(id, stored);
      return { ...stored };
    },

    async updateHealth(workspaceId, integrationId, update) {
      const existing = records.get(integrationId);
      if (!existing || existing.workspaceId !== workspaceId) return null;
      existing.healthStatus = update.healthStatus;
      existing.lastCheckedAt = update.lastCheckedAt;
      existing.lastError = update.lastError;
      existing.updatedAt = update.lastCheckedAt;
      return { ...existing };
    },

    async deleteById(workspaceId, integrationId) {
      const existing = records.get(integrationId);
      if (!existing || existing.workspaceId !== workspaceId) return false;
      records.delete(integrationId);
      return true;
    },
  };
}

describe('AES-256-GCM integration vault & real health evaluation', () => {
  it('encrypts secrets cleanly and detects authTag tampering', () => {
    const blob = encryptSecrets({ accessToken: 'EAAB-secret', appSecret: 'sec-123' }, MASTER_KEY);
    expect(blob.ciphertext).not.toContain('EAAB-secret');
    expect(blob.ciphertext).not.toContain('sec-123');
    expect(blob.keyVersion).toBe(1);
    expect(decryptSecrets(blob, MASTER_KEY)).toEqual({ accessToken: 'EAAB-secret', appSecret: 'sec-123' });

    const tampered = { ...blob, authTag: '0'.repeat(blob.authTag.length) };
    expect(() => decryptSecrets(tampered, MASTER_KEY)).toThrow();
  });

  it('binds optional AAD and rejects wrong or missing AAD on decrypt', () => {
    const blob = encryptSecrets({ apiKey: 'sk-aad-secret' }, MASTER_KEY, '1:ws-a:openai');
    expect(decryptSecrets(blob, MASTER_KEY, '1:ws-a:openai')).toEqual({ apiKey: 'sk-aad-secret' });
    expect(() => decryptSecrets(blob, MASTER_KEY, '1:ws-b:openai')).toThrow();
    expect(() => decryptSecrets(blob, MASTER_KEY, '1:ws-a:anthropic')).toThrow();
    expect(() => decryptSecrets(blob, MASTER_KEY, '2:ws-a:openai')).toThrow();
    expect(() => decryptSecrets(blob, MASTER_KEY)).toThrow();
  });

  it('uses unique random IVs and detects ciphertext, IV, and wrong-key tampering', () => {
    const a = encryptSecrets({ apiKey: 'rk_live_abc' }, MASTER_KEY);
    const b = encryptSecrets({ apiKey: 'rk_live_abc' }, MASTER_KEY);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);

    const flippedByte = (parseInt(a.ciphertext.slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, '0');
    expect(() =>
      decryptSecrets({ ...a, ciphertext: flippedByte + a.ciphertext.slice(2) }, MASTER_KEY)
    ).toThrow();
    expect(() => decryptSecrets({ ...a, iv: '1'.repeat(a.iv.length) }, MASTER_KEY)).toThrow();
    expect(() => decryptSecrets(a, WRONG_KEY)).toThrow();
    expect(() => encryptSecrets({ apiKey: 'x' }, 'short-key')).toThrow();
    expect(() => encryptSecrets({ apiKey: 'x' }, 'g'.repeat(64))).toThrow();
    expect(() => decryptSecrets(a, 'short-key')).toThrow();
  });

  it('rejects non-string secret values and prototype-polluting keys', () => {
    expect(() =>
      encryptSecrets({ ok: 123 as unknown as string }, MASTER_KEY)
    ).toThrow();
    expect(() =>
      encryptSecrets(JSON.parse('{"__proto__":"bad"}'), MASTER_KEY)
    ).toThrow();
  });

  it('redacts overlapping secrets longest-first without leaking suffixes', () => {
    const redacted = redactSecretValues(
      'Failed token EAAB-full-secret-suffix-999 and prefix EAAB and dup EAAB',
      {
        shortPrefix: 'EAAB',
        dupPrefix: 'EAAB',
        fullToken: 'EAAB-full-secret-suffix-999',
        tiny: 'ab',
      }
    );
    expect(redacted).toBe('Failed token [REDACTED] and prefix [REDACTED] and dup [REDACTED]');
    expect(redacted).not.toContain('EAAB');
    expect(redacted).not.toContain('-full-secret-suffix-999');
  });

  it('deterministically flags expired tokens without Math.random()', () => {
    const randomSpy = vi.spyOn(Math, 'random');
    try {
      const expired = evaluateIntegrationHealth({
        tokenExpiresAt: new Date(Date.now() - 60_000),
        probeOk: true,
      });
      expect(expired.healthStatus).toBe('TOKEN_EXPIRED');
      expect(expired.healthy).toBe(false);
      expect(randomSpy).not.toHaveBeenCalled();

      const refreshExpired = evaluateIntegrationHealth({
        tokenExpiresAt: new Date(Date.now() + 60_000),
        refreshExpiresAt: new Date(Date.now() - 10_000),
        probeOk: true,
      });
      expect(refreshExpired.healthStatus).toBe('REFRESH_REQUIRED');
      expect(refreshExpired.healthy).toBe(false);

      const unconfigured = evaluateIntegrationHealth({
        hasSecrets: false,
        probeOk: true,
      });
      expect(unconfigured.healthStatus).toBe('UNCONFIGURED');
      expect(unconfigured.healthy).toBe(false);

      const disconnected = evaluateIntegrationHealth({
        status: 'disconnected',
        probeOk: true,
      });
      expect(disconnected.healthStatus).toBe('UNCONFIGURED');
      expect(disconnected.healthy).toBe(false);

      const unhealthy = evaluateIntegrationHealth({
        tokenExpiresAt: new Date(Date.now() + 60_000),
        probeOk: false,
        probeError: 'HTTP 401 Unauthorized',
      });
      expect(unhealthy.healthStatus).toBe('UNHEALTHY');
      expect(unhealthy.healthy).toBe(false);
      expect(unhealthy.error).toBe('HTTP 401 Unauthorized');

      const healthy = evaluateIntegrationHealth({
        tokenExpiresAt: new Date(Date.now() + 60_000),
        refreshExpiresAt: new Date(Date.now() + 86_400_000),
        probeOk: true,
      });
      expect(healthy.healthStatus).toBe('HEALTHY');
      expect(healthy.healthy).toBe(true);
      expect(randomSpy).not.toHaveBeenCalled();
    } finally {
      randomSpy.mockRestore();
    }
  });
});

describe('WorkspaceIntegration schema, providers, and X analytics gating', () => {
  it('enforces tenantPlugin fail-closed isolation and hides encryptedSecrets by default', async () => {
    await expect(WorkspaceIntegrationModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(WorkspaceIntegrationModel.aggregate([{ $group: { _id: '$provider' } }])).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );

    const encryptedPath = WorkspaceIntegrationModel.schema.path('encryptedSecrets') as {
      options?: { select?: boolean };
    };
    expect(encryptedPath.options?.select).toBe(false);

    const wsId = new mongoose.Types.ObjectId();
    const doc = new WorkspaceIntegrationModel({
      workspaceId: wsId,
      provider: 'meta',
      authMode: 'byo_app_credentials',
      isByok: true,
      status: 'active',
      encryptedSecrets: encryptSecrets({ accessToken: 'EAAB-hidden' }, MASTER_KEY),
      configuredSecretKeys: ['accessToken'],
    });
    const json = doc.toJSON() as unknown as Record<string, unknown>;
    expect(json).not.toHaveProperty('encryptedSecrets');
    expect(JSON.stringify(json)).not.toContain('EAAB-hidden');
  });

  it('includes all required marketing + AI BYOK providers, excludes expo_push, and supports all 4 authModes', () => {
    expect(AUTH_MODES).toEqual([
      'platform_managed',
      'oauth_managed',
      'byo_app_credentials',
      'system_user_token',
    ]);

    const expectedProviders = [
      'meta',
      'linkedin',
      'google_business',
      'youtube',
      'tiktok',
      'x_twitter',
      'pinterest',
      'meta_ads',
      'google_ads',
      'linkedin_ads',
      'tiktok_ads',
      'meta_whatsapp_cloud',
      'resend_email',
      'aws_ses',
      'resend_inbound_mx',
      'ses_inbound_mx',
      'twilio_sms',
      'smsgatewayhub_dlt',
      'msg91_dlt',
      'gupshup_rcs',
      'web_push',
      'shopify',
      'woocommerce',
      'cal_com',
      'google_calendar',
      'google_search_console',
      'wordpress',
      'webflow',
      'openai',
      'anthropic',
      'google_gemini',
      'runway',
    ];
    for (const provider of expectedProviders) {
      expect(INTEGRATION_PROVIDERS).toContain(provider);
    }
    expect(INTEGRATION_PROVIDERS).not.toContain('expo_push');
    expect(INTERNAL_MOBILE_PUSH_PROVIDER).toBe('expo_push');

    const badDoc = new WorkspaceIntegrationModel({
      workspaceId: new mongoose.Types.ObjectId(),
      provider: 'expo_push',
      authMode: 'platform_managed',
    });
    expect(badDoc.validateSync()?.errors.provider).toBeDefined();
  });

  it('gates x_twitter read analytics unless tier === basic_plus or authMode === byo_app_credentials', () => {
    expect(computeIntegrationCapabilities({ provider: 'x_twitter', authMode: 'oauth_managed' }).analyticsRead).toBe(
      false
    );
    expect(
      computeIntegrationCapabilities({ provider: 'x_twitter', authMode: 'platform_managed', tier: 'basic' })
        .analyticsRead
    ).toBe(false);
    expect(
      computeIntegrationCapabilities({ provider: 'x_twitter', authMode: 'system_user_token', tier: 'free' })
        .analyticsRead
    ).toBe(false);
    expect(
      computeIntegrationCapabilities({ provider: 'x_twitter', authMode: 'oauth_managed', tier: 'basic_plus' })
        .analyticsRead
    ).toBe(true);
    expect(
      computeIntegrationCapabilities({ provider: 'x_twitter', authMode: 'platform_managed', tier: 'basic_plus' })
        .analyticsRead
    ).toBe(true);
    expect(
      computeIntegrationCapabilities({ provider: 'x_twitter', authMode: 'byo_app_credentials' }).analyticsRead
    ).toBe(true);
    expect(
      computeIntegrationCapabilities({ provider: 'x_twitter', authMode: 'byo_app_credentials', tier: 'free' })
        .analyticsRead
    ).toBe(true);
    expect(computeIntegrationCapabilities({ provider: 'meta', authMode: 'oauth_managed' }).analyticsRead).toBe(true);
  });
});

describe('dual-mode auth resolver & deterministic health checks', () => {
  const wsA = new mongoose.Types.ObjectId().toHexString();
  const wsB = new mongoose.Types.ObjectId().toHexString();

  it('resolves platform fallback, BYOK overrides (including AI providers), and isolates tenants', async () => {
    const store = createInMemoryIntegrationStore();
    const platformDefaults: Record<string, Record<string, string>> = {
      resend_email: { apiKey: 'platform-resend-key' },
    };

    const service = new IntegrationsService({
      store,
      vaultMasterKey: MASTER_KEY,
      getPlatformCredentials: (provider) => platformDefaults[provider] ?? null,
    });

    // No record yet -> platform fallback when allowed
    const fallback = await resolveProviderCredentials(wsA, 'resend_email', {
      store,
      vaultMasterKey: MASTER_KEY,
      getPlatformCredentials: (provider) => platformDefaults[provider] ?? null,
    });
    expect(fallback).toEqual({
      mode: 'platform_managed',
      isByok: false,
      secrets: { apiKey: 'platform-resend-key' },
    });
    // Mutating returned secrets must not mutate platform defaults
    fallback.secrets.apiKey = 'mutated';
    expect(platformDefaults.resend_email.apiKey).toBe('platform-resend-key');

    // Disallow platform fallback when no workspace record exists
    await expect(
      service.resolveProviderCredentials(wsA, 'resend_email', { allowPlatformFallback: false })
    ).rejects.toMatchObject({ statusCode: 404 });

    // Workspace A registers platform_managed without secrets -> still isByok: false
    const managedRec = await service.createIntegration(wsA, {
      provider: 'resend_email',
      authMode: 'platform_managed',
      accountName: 'Default Email',
    });
    expect(managedRec.isByok).toBe(false);
    expect(managedRec.hasSecrets).toBe(false);
    expect(await service.resolveProviderCredentials(wsA, 'resend_email')).toEqual({
      mode: 'platform_managed',
      isByok: false,
      secrets: { apiKey: 'platform-resend-key' },
    });

    // Workspace B overrides platform_managed with tenant credentials -> isByok: true
    const byokOverride = await service.createIntegration(wsB, {
      provider: 'resend_email',
      authMode: 'platform_managed',
      accountName: 'BYOK Resend',
      secrets: { apiKey: 'tenant-b-resend-key' },
    });
    expect(byokOverride.isByok).toBe(true);
    expect(byokOverride.hasSecrets).toBe(true);
    expect(byokOverride.configuredSecretKeys).toEqual(['apiKey']);
    expect(await service.resolveProviderCredentials(wsB, 'resend_email')).toEqual({
      mode: 'platform_managed',
      isByok: true,
      secrets: { apiKey: 'tenant-b-resend-key' },
    });

    // Workspace A still resolves platform default (no cross-tenant leakage)
    expect(await service.resolveProviderCredentials(wsA, 'resend_email')).toEqual({
      mode: 'platform_managed',
      isByok: false,
      secrets: { apiKey: 'platform-resend-key' },
    });

    // AI BYOK provider round-trip (openai)
    const openaiRec = await service.createIntegration(wsA, {
      provider: 'openai',
      authMode: 'byo_app_credentials',
      accountName: 'Alpha OpenAI Key',
      secrets: { apiKey: 'sk-proj-alpha-openai-999' },
    });
    expect(openaiRec.provider).toBe('openai');
    expect(openaiRec.isByok).toBe(true);
    expect(JSON.stringify(openaiRec)).not.toContain('sk-proj-alpha-openai-999');
    expect(await service.resolveProviderCredentials(wsA, 'openai')).toEqual({
      mode: 'byo_app_credentials',
      isByok: true,
      secrets: { apiKey: 'sk-proj-alpha-openai-999' },
    });
    await expect(service.resolveProviderCredentials(wsB, 'openai')).rejects.toMatchObject({
      statusCode: 404,
    });

    // Workspace A adds BYO WhatsApp System User Token -> isByok: true
    await service.createIntegration(wsA, {
      provider: 'meta_whatsapp_cloud',
      authMode: 'system_user_token',
      accountExternalId: 'waba-123',
      secrets: { systemUserToken: 'EAAG-wa-secret' },
    });
    expect(await service.resolveProviderCredentials(wsA, 'meta_whatsapp_cloud')).toEqual({
      mode: 'system_user_token',
      isByok: true,
      secrets: { systemUserToken: 'EAAG-wa-secret' },
    });
    await expect(service.resolveProviderCredentials(wsB, 'meta_whatsapp_cloud')).rejects.toMatchObject({
      statusCode: 404,
    });

    // OAuth managed -> isByok: false
    await service.createIntegration(wsA, {
      provider: 'linkedin',
      authMode: 'oauth_managed',
      accountExternalId: 'urn:li:org:42',
      secrets: { accessToken: 'li-oauth-tok' },
    });
    expect(await service.resolveProviderCredentials(wsA, 'linkedin')).toEqual({
      mode: 'oauth_managed',
      isByok: false,
      secrets: { accessToken: 'li-oauth-tok' },
    });
  });

  it('rejects transplanted ciphertexts across workspaceId, provider, or tampered keyVersion via AAD', async () => {
    const store = createInMemoryIntegrationStore();
    const service = new IntegrationsService({
      store,
      vaultMasterKey: MASTER_KEY,
    });

    const created = await service.createIntegration(wsA, {
      provider: 'meta',
      authMode: 'byo_app_credentials',
      accountExternalId: 'page-aad',
      secrets: { accessToken: 'EAAB-bound-secret' },
    });

    const originalRecord = store.records.get(created.id);
    expect(originalRecord?.encryptedSecrets).toBeDefined();
    const blob = originalRecord!.encryptedSecrets!;

    // Transplanted to another workspace
    const crossWsId = new mongoose.Types.ObjectId().toHexString();
    store.records.set(crossWsId, {
      ...originalRecord!,
      id: crossWsId,
      workspaceId: wsB,
      encryptedSecrets: { ...blob },
    });
    await expect(service.resolveProviderCredentials(wsB, 'meta')).rejects.toMatchObject({
      statusCode: 500,
    });
    const crossWsHealth = await service.checkIntegrationHealth(wsB, crossWsId);
    expect(crossWsHealth.healthStatus).toBe('UNHEALTHY');
    expect(crossWsHealth.healthy).toBe(false);
    expect(crossWsHealth.lastError).toMatch(/decrypt/i);

    // Transplanted to another provider inside the same workspace
    const crossProviderId = new mongoose.Types.ObjectId().toHexString();
    store.records.set(crossProviderId, {
      ...originalRecord!,
      id: crossProviderId,
      workspaceId: wsA,
      provider: 'linkedin',
      encryptedSecrets: { ...blob },
    });
    await expect(service.resolveProviderCredentials(wsA, 'linkedin')).rejects.toMatchObject({
      statusCode: 500,
    });

    // Tampered keyVersion on original record
    originalRecord!.encryptedSecrets = { ...blob, keyVersion: blob.keyVersion + 1 };
    await expect(service.resolveProviderCredentials(wsA, 'meta')).rejects.toMatchObject({
      statusCode: 500,
    });
  });

  it('does not fall back to platform credentials when workspace explicitly disconnected the provider', async () => {
    const store = createInMemoryIntegrationStore();
    const service = new IntegrationsService({
      store,
      vaultMasterKey: MASTER_KEY,
      getPlatformCredentials: (provider) =>
        provider === 'resend_email' ? { apiKey: 'platform-resend-key' } : null,
    });

    await service.createIntegration(wsA, {
      provider: 'resend_email',
      authMode: 'platform_managed',
      status: 'disconnected',
    });

    await expect(service.resolveProviderCredentials(wsA, 'resend_email')).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('fails closed without probeFn, handles refreshExpiresAt, redacts overlapping probe errors, and verifies key errors', async () => {
    const store = createInMemoryIntegrationStore();
    const service = new IntegrationsService({
      store,
      vaultMasterKey: MASTER_KEY,
    });

    const valid = await service.createIntegration(wsA, {
      provider: 'meta',
      authMode: 'byo_app_credentials',
      accountExternalId: 'page-1',
      secrets: {
        shortPrefix: 'EAAB',
        accessToken: 'EAAB-live-token-999',
      },
      tokenExpiresAt: new Date(Date.now() + 3600_000),
    });

    // Calling checkIntegrationHealth without probeFn MUST fail closed (never HEALTHY)
    const noProbeResult = await checkIntegrationHealth(wsA, valid.id, undefined, {
      store,
      vaultMasterKey: MASTER_KEY,
    });
    expect(noProbeResult.healthStatus).not.toBe('HEALTHY');
    expect(noProbeResult.healthStatus).toBe('UNHEALTHY');
    expect(noProbeResult.healthy).toBe(false);
    expect(noProbeResult.lastError).toMatch(/probe is not configured/i);

    // Explicit mock probeFn returning ok -> HEALTHY
    const okProbe = vi.fn(async (ctx: { secrets: Record<string, string> }) => ({
      ok: ctx.secrets.accessToken === 'EAAB-live-token-999',
    }));
    const okResult = await checkIntegrationHealth(wsA, valid.id, okProbe, {
      store,
      vaultMasterKey: MASTER_KEY,
    });
    expect(okProbe).toHaveBeenCalledTimes(1);
    expect(okResult.healthStatus).toBe('HEALTHY');
    expect(okResult.healthy).toBe(true);

    // Probe returns { ok: false, error } leaking overlapping secrets -> zero suffix leak
    const returningLeakProbe = vi.fn(async () => ({
      ok: false,
      error: 'Upstream rejected EAAB-live-token-999 (prefix EAAB)',
    }));
    const returnedFail = await service.checkIntegrationHealth(wsA, valid.id, returningLeakProbe);
    expect(returnedFail.healthStatus).toBe('UNHEALTHY');
    expect(returnedFail.healthy).toBe(false);
    expect(returnedFail.lastError).toBe('Upstream rejected [REDACTED] (prefix [REDACTED])');
    expect(returnedFail.lastError).not.toContain('EAAB');
    expect(returnedFail.lastError).not.toContain('-live-token-999');

    // Probe throws error leaking secret -> redacted before persisting/returning
    const throwingLeakProbe = vi.fn(async () => {
      throw new Error('Upstream rejected token EAAB-live-token-999');
    });
    const failedResult = await service.checkIntegrationHealth(wsA, valid.id, throwingLeakProbe);
    expect(failedResult.healthStatus).toBe('UNHEALTHY');
    expect(failedResult.healthy).toBe(false);
    expect(failedResult.lastError).not.toContain('EAAB-live-token-999');
    expect(failedResult.lastError).not.toContain('-live-token-999');
    expect(failedResult.lastError).toContain('[REDACTED]');

    // Expired access token -> TOKEN_EXPIRED without calling probeFn
    const expired = await service.createIntegration(wsA, {
      provider: 'google_business',
      authMode: 'oauth_managed',
      accountExternalId: 'gbp-1',
      secrets: { accessToken: 'ya29-expired' },
      tokenExpiresAt: new Date(Date.now() - 60_000),
    });
    const neverCalledProbe = vi.fn(async () => ({ ok: true }));
    const expiredResult = await service.checkIntegrationHealth(wsA, expired.id, neverCalledProbe);
    expect(neverCalledProbe).not.toHaveBeenCalled();
    expect(expiredResult.healthStatus).toBe('TOKEN_EXPIRED');

    // Expired refresh token -> REFRESH_REQUIRED without calling probeFn
    const refreshExpired = await service.createIntegration(wsA, {
      provider: 'youtube',
      authMode: 'oauth_managed',
      accountExternalId: 'yt-1',
      secrets: { accessToken: 'ya29-live', refreshToken: '1//old' },
      tokenExpiresAt: new Date(Date.now() + 3600_000),
      refreshExpiresAt: new Date(Date.now() - 5_000),
    });
    const refreshResult = await service.checkIntegrationHealth(wsA, refreshExpired.id, neverCalledProbe);
    expect(neverCalledProbe).not.toHaveBeenCalled();
    expect(refreshResult.healthStatus).toBe('REFRESH_REQUIRED');
    expect(refreshResult.healthy).toBe(false);

    // Wrong master key -> UNHEALTHY without leaking plaintext or throwing
    const wrongKeyService = new IntegrationsService({
      store,
      vaultMasterKey: WRONG_KEY,
    });
    const decryptFailResult = await wrongKeyService.checkIntegrationHealth(wsA, valid.id, okProbe);
    expect(decryptFailResult.healthStatus).toBe('UNHEALTHY');
    expect(decryptFailResult.lastError).toMatch(/decrypt/i);

    // Cross-tenant health check returns 404
    await expect(service.checkIntegrationHealth(wsB, valid.id, okProbe)).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});

describe('integrations HTTP routes (RBAC, redaction & tenant isolation)', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
  });

  async function buildIntegrationsTestApp() {
    const authStore = createInMemoryAuthStore();
    const integrationStore = createInMemoryIntegrationStore();

    const orgAId = new mongoose.Types.ObjectId().toHexString();
    const orgBId = new mongoose.Types.ObjectId().toHexString();
    const wsAId = new mongoose.Types.ObjectId().toHexString();
    const wsBId = new mongoose.Types.ObjectId().toHexString();
    const ownerAId = new mongoose.Types.ObjectId().toHexString();
    const managerAId = new mongoose.Types.ObjectId().toHexString();
    const creatorAId = new mongoose.Types.ObjectId().toHexString();
    const ownerBId = new mongoose.Types.ObjectId().toHexString();

    const uk = getRegulationProfile('GB');
    authStore.seedOrganization({
      id: orgAId,
      name: 'Alpha',
      slug: 'alpha',
      dataRegion: uk.dataRegion,
      billingCountry: 'GB',
      primaryCurrency: uk.currency,
      creditBalance: 0,
      status: 'active',
      ownerUserId: ownerAId,
    });
    authStore.seedWorkspace({
      id: wsAId,
      organizationId: orgAId,
      name: 'Alpha Studio',
      slug: 'alpha-studio',
      country: 'GB',
      currency: uk.currency,
      timezone: uk.defaultTimezone,
      locale: uk.defaultLocale,
      dataRegion: uk.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({ organizationId: orgAId, workspaceId: wsAId, userId: ownerAId, role: 'ORG_OWNER', status: 'active' });
    authStore.seedMembership({ organizationId: orgAId, workspaceId: wsAId, userId: managerAId, role: 'MARKETING_MANAGER', status: 'active' });
    authStore.seedMembership({ organizationId: orgAId, workspaceId: wsAId, userId: creatorAId, role: 'CREATOR', status: 'active' });

    authStore.seedOrganization({
      id: orgBId,
      name: 'Beta',
      slug: 'beta',
      dataRegion: uk.dataRegion,
      billingCountry: 'GB',
      primaryCurrency: uk.currency,
      creditBalance: 0,
      status: 'active',
      ownerUserId: ownerBId,
    });
    authStore.seedWorkspace({
      id: wsBId,
      organizationId: orgBId,
      name: 'Beta Studio',
      slug: 'beta-studio',
      country: 'GB',
      currency: uk.currency,
      timezone: uk.defaultTimezone,
      locale: uk.defaultLocale,
      dataRegion: uk.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({ organizationId: orgBId, workspaceId: wsBId, userId: ownerBId, role: 'ORG_OWNER', status: 'active' });

    const app = Fastify({ logger: false });
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: (input) => authStore.resolveMembership(input),
    });

    const integrationsService = new IntegrationsService({
      store: integrationStore,
      vaultMasterKey: MASTER_KEY,
    });

    registerIntegrationRoutes(app, {
      integrationsService,
      probeFn: async (ctx) => ({
        ok: ctx.provider !== 'tiktok',
        error: ctx.provider === 'tiktok' ? `Rejected ${ctx.secrets.accessToken ?? ''}` : undefined,
      }),
    });

    await app.ready();
    appsToClose.push(app);

    const ownerAToken = await signAccessToken({ userId: ownerAId, organizationId: orgAId, defaultWorkspaceId: wsAId }, TEST_JWT_SECRET);
    const managerAToken = await signAccessToken({ userId: managerAId, organizationId: orgAId, defaultWorkspaceId: wsAId }, TEST_JWT_SECRET);
    const creatorAToken = await signAccessToken({ userId: creatorAId, organizationId: orgAId, defaultWorkspaceId: wsAId }, TEST_JWT_SECRET);
    const ownerBToken = await signAccessToken({ userId: ownerBId, organizationId: orgBId, defaultWorkspaceId: wsBId }, TEST_JWT_SECRET);

    return { app, integrationStore, wsAId, wsBId, ownerAToken, managerAToken, creatorAToken, ownerBToken };
  }

  it('enforces RBAC, rejects expo_push, redacts secrets on all responses, and isolates tenants', async () => {
    const { app, wsAId, wsBId, ownerAToken, managerAToken, creatorAToken, ownerBToken } =
      await buildIntegrationsTestApp();

    // Unauthenticated -> 401
    expect((await app.inject({ method: 'GET', url: '/api/v1/integrations' })).statusCode).toBe(401);

    // CREATOR lacks integrations:read and integrations:manage -> 403
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/integrations',
          headers: { authorization: `Bearer ${creatorAToken}`, 'x-workspace-id': wsAId },
        })
      ).statusCode
    ).toBe(403);

    // MARKETING_MANAGER can read but cannot manage -> 200 GET, 403 POST
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/integrations',
          headers: { authorization: `Bearer ${managerAToken}`, 'x-workspace-id': wsAId },
        })
      ).statusCode
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/integrations',
          headers: { authorization: `Bearer ${managerAToken}`, 'x-workspace-id': wsAId },
          payload: { provider: 'meta', authMode: 'byo_app_credentials', secrets: { accessToken: 'tok' } },
        })
      ).statusCode
    ).toBe(403);

    // Reject expo_push as an outbound marketing integration
    const expoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/integrations',
      headers: { authorization: `Bearer ${ownerAToken}`, 'x-workspace-id': wsAId },
      payload: { provider: 'expo_push', authMode: 'platform_managed' },
    });
    expect(expoRes.statusCode).toBe(400);
    expect(expoRes.body).toMatch(/expo_push/);
    expect(expoRes.body).toMatch(/web_push/);

    // Create web_push (VAPID) integration -> 201 and zero secret leakage
    const vapidSecret = 'vapid-private-super-secret-xyz';
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/integrations',
      headers: { authorization: `Bearer ${ownerAToken}`, 'x-workspace-id': wsAId },
      payload: {
        provider: 'web_push',
        authMode: 'byo_app_credentials',
        accountName: 'Hosted Funnels VAPID',
        secrets: {
          vapidPublicKey: 'BP-public-key',
          vapidPrivateKey: vapidSecret,
          subject: 'mailto:ops@alpha.example',
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    expect(createRes.body).not.toContain(vapidSecret);
    expect(createRes.body).not.toContain('encryptedSecrets');
    expect(createRes.body).not.toContain('ciphertext');
    const created = createRes.json() as {
      integration: {
        id: string;
        hasSecrets: boolean;
        isByok: boolean;
        configuredSecretKeys: string[];
      };
    };
    expect(created.integration.hasSecrets).toBe(true);
    expect(created.integration.isByok).toBe(true);
    expect(created.integration.configuredSecretKeys).toEqual([
      'subject',
      'vapidPrivateKey',
      'vapidPublicKey',
    ]);

    // Create X integration without basic_plus -> analyticsRead false
    const xRes = await app.inject({
      method: 'POST',
      url: '/api/v1/integrations',
      headers: { authorization: `Bearer ${ownerAToken}`, 'x-workspace-id': wsAId },
      payload: {
        provider: 'x_twitter',
        authMode: 'oauth_managed',
        accountName: '@alpha',
        secrets: { accessToken: 'x-secret-oauth-token' },
      },
    });
    expect(xRes.statusCode).toBe(201);
    expect(xRes.body).not.toContain('x-secret-oauth-token');
    expect(xRes.json().integration.capabilities.analyticsRead).toBe(false);

    // List integrations -> redacted
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/integrations',
      headers: { authorization: `Bearer ${ownerAToken}`, 'x-workspace-id': wsAId },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body).not.toContain(vapidSecret);
    expect(listRes.body).not.toContain('x-secret-oauth-token');
    expect(listRes.body).not.toContain('encryptedSecrets');
    expect(listRes.json().integrations).toHaveLength(2);

    // Health check -> HEALTHY, no secrets leaked
    const healthRes = await app.inject({
      method: 'POST',
      url: `/api/v1/integrations/${created.integration.id}/health`,
      headers: { authorization: `Bearer ${ownerAToken}`, 'x-workspace-id': wsAId },
    });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().healthStatus).toBe('HEALTHY');
    expect(healthRes.body).not.toContain(vapidSecret);

    // Cross-tenant isolation: Workspace B cannot see, health-check, or delete Workspace A's integration
    const betaList = await app.inject({
      method: 'GET',
      url: '/api/v1/integrations',
      headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
    });
    expect(betaList.json().integrations).toHaveLength(0);

    const betaHealth = await app.inject({
      method: 'POST',
      url: `/api/v1/integrations/${created.integration.id}/health`,
      headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
    });
    expect(betaHealth.statusCode).toBe(404);

    const betaDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/integrations/${created.integration.id}`,
      headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsBId },
    });
    expect(betaDelete.statusCode).toBe(404);

    // Delete from Workspace A -> 200, second delete -> 404
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/integrations/${created.integration.id}`,
      headers: { authorization: `Bearer ${ownerAToken}`, 'x-workspace-id': wsAId },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ ok: true, id: created.integration.id });

    const delAgain = await app.inject({
      method: 'DELETE',
      url: `/api/v1/integrations/${created.integration.id}`,
      headers: { authorization: `Bearer ${ownerAToken}`, 'x-workspace-id': wsAId },
    });
    expect(delAgain.statusCode).toBe(404);
  });
});
