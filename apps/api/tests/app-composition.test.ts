import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import { buildApiApp, type ApiAppDeps } from '../src/app.js';
import { signAccessToken } from '../src/plugins/auth-guard.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { createInMemoryAuthStore } from './helpers/auth-test-app.js';
import {
  IntegrationsService,
  type IntegrationStore,
} from '../src/modules/integrations/integrations.service.js';
import { CreditLedgerService } from '../src/modules/billing/credit-ledger.service.js';
import { InMemoryAtomicCreditStore } from '../src/modules/billing/credit-ledger.store.js';
import { BillingRouterService } from '../src/modules/billing/billing-router.service.js';
import { InMemoryBillingStore } from '../src/modules/billing/billing.store.js';
import {
  BrandKitService,
  type BrandKitStore,
} from '../src/modules/catalog/brand-kit.service.js';
import {
  SubjectService,
  type SubjectStore,
} from '../src/modules/catalog/subject.service.js';
import { DsarService } from '../src/modules/compliance/dsar.service.js';
import type { DsarStore } from '../src/modules/compliance/dsar.store.js';
import { UnifiedAIService } from '../src/modules/ai-studio/unified-ai.service.js';
import { CreativeStudioService } from '../src/modules/ai-studio/creative-studio.service.js';
import { SocialPostService } from '../src/modules/social/social-post.service.js';
import { InMemorySocialPostStore } from '../src/modules/social/social-post.store.js';
import { MessagingService } from '../src/modules/messaging/messaging.service.js';
import { InMemoryMessagingStore } from '../src/modules/messaging/messaging.store.js';
import { LegacyService } from '../src/modules/legacy-bridge/legacy.service.js';
import { createInMemoryLegacyStore } from '../src/modules/legacy-bridge/legacy.memory-store.js';

const TEST_JWT_SECRET = 'app-composition-test-jwt-secret-32chars!';
const TEST_VAULT_KEY = 'a'.repeat(64);

function createCompositionTestDeps(overrides: Partial<ApiAppDeps> = {}) {
  const authStore = createInMemoryAuthStore();
  const orgId = new mongoose.Types.ObjectId().toHexString();
  const workspaceId = new mongoose.Types.ObjectId().toHexString();
  const userId = new mongoose.Types.ObjectId().toHexString();
  const uk = getRegulationProfile('GB');

  authStore.seedOrganization({
    id: orgId,
    name: 'Intellivia HQ',
    slug: 'intellivia-hq',
    dataRegion: uk.dataRegion,
    billingCountry: 'GB',
    primaryCurrency: uk.currency,
    creditBalance: 500,
    status: 'active',
    ownerUserId: userId,
  });
  authStore.seedWorkspace({
    id: workspaceId,
    organizationId: orgId,
    name: 'Intellivia HQ Workspace',
    slug: 'intellivia-hq',
    country: 'GB',
    currency: uk.currency,
    timezone: uk.defaultTimezone,
    locale: uk.defaultLocale,
    dataRegion: uk.dataRegion,
    status: 'active',
  });
  authStore.seedUser({
    id: userId,
    email: 'owner@intelliviaai.com',
    passwordHash: 'not-used',
    name: 'Owner',
    defaultOrganizationId: orgId,
    defaultWorkspaceId: workspaceId,
    status: 'active',
  });
  authStore.seedMembership({
    organizationId: orgId,
    workspaceId,
    userId,
    role: 'ORG_OWNER',
    status: 'active',
  });

  const authService = new AuthService({ jwtSecret: TEST_JWT_SECRET, store: authStore });
  const integrationStore: IntegrationStore = {
    async listByWorkspace() {
      return [];
    },
    async findById() {
      return null;
    },
    async findByProvider() {
      return [];
    },
    async create() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async updateHealth() {
      return null;
    },
    async deleteById() {
      return false;
    },
  };
  const integrationsService = new IntegrationsService({
    vaultMasterKey: TEST_VAULT_KEY,
    store: integrationStore,
  });
  const creditLedger = new CreditLedgerService(
    new InMemoryAtomicCreditStore({ [orgId]: 500 })
  );
  const billingStore = new InMemoryBillingStore({
    [orgId]: { billingCountry: 'GB', primaryCurrency: 'GBP', status: 'active' },
  });
  const billingService = new BillingRouterService({
    billingStore,
    creditLedger,
    webBaseUrl: 'https://app.intelliviaai.com',
  });
  const brandKitStore: BrandKitStore = {
    async findByWorkspaceId() {
      return null;
    },
    async upsertByWorkspaceId() {
      throw new Error('Not implemented in composition smoke stub');
    },
  };
  const brandKitService = new BrandKitService({
    store: brandKitStore,
    getWorkspaceDefaults: async () => ({
      name: 'Intellivia HQ Workspace',
      country: 'GB',
      currency: 'GBP',
      locale: 'en-GB',
    }),
  });
  const subjectStore: SubjectStore = {
    async listByWorkspace() {
      return [];
    },
    async findById() {
      return null;
    },
    async create() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async updateById() {
      return null;
    },
    async deleteById() {
      return false;
    },
  };
  const subjectService = new SubjectService({ store: subjectStore });
  const dsarStore: DsarStore = {
    async findContactById() {
      return null;
    },
    async findContactByEmail() {
      return null;
    },
    async findContactByPhone() {
      return null;
    },
    async createContact() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async updateContact() {
      return null;
    },
    async createConsentRecord() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async listConsentRecordsByContact() {
      return [];
    },
    async anonymizeConsentRecordsByContact() {
      return 0;
    },
    async createPrivacyRequest() {
      throw new Error('Not implemented in composition smoke stub');
    },
    async listPrivacyRequestsByContact() {
      return [];
    },
    async anonymizePrivacyRequestsByContact() {
      return 0;
    },
  };
  const dsarService = new DsarService({
    store: dsarStore,
    getWorkspaceCountry: async () => 'GB',
  });
  const unifiedAIService = new UnifiedAIService({
    integrationsService,
    creditLedgerService: creditLedger,
  });
  const creativeStudioService = new CreativeStudioService({
    integrationsService,
    creditLedgerService: creditLedger,
  });
  const socialPostService = new SocialPostService({
    store: new InMemorySocialPostStore(),
    enqueueOutbox: async () => ({}),
  });
  const messagingService = new MessagingService({
    store: new InMemoryMessagingStore(),
    creditLedger,
    integrationsService,
    enqueueOutbox: async () => ({}),
  });
  const legacyService = new LegacyService({
    jwtSecret: TEST_JWT_SECRET,
    store: createInMemoryLegacyStore(),
    resolveFlagshipWorkspace: async () => ({
      organizationId: orgId,
      workspaceId,
      ownerUserId: userId,
    }),
    findUserByEmail: (email) => authStore.findUserByEmail(email),
    findUserById: (id) => authStore.findUserById(id),
    resolveMembership: (input) => authStore.resolveMembership(input),
    enqueueOutbox: async () => ({}),
  });

  const deps: ApiAppDeps = {
    jwtSecret: TEST_JWT_SECRET,
    nodeEnv: 'production',
    isProduction: true,
    webBaseUrl: 'https://app.intelliviaai.com',
    resolveMembership: (input) => authStore.resolveMembership(input),
    checkReadiness: async () => ({ mongo: true, redis: true }),
    authService,
    integrationsService,
    billingService,
    brandKitService,
    subjectService,
    dsarService,
    unifiedAIService,
    creativeStudioService,
    socialPostService,
    messagingService,
    legacyService,
    ...overrides,
  };

  return { deps, orgId, workspaceId, userId };
}

describe('API Composition Root (apps/api/src/app.ts)', () => {
  it('exposes /healthz returning 200 when ready and 503 when degraded', async () => {
    const { deps } = createCompositionTestDeps();
    const healthyApp = await buildApiApp(deps);
    const okRes = await healthyApp.inject({ method: 'GET', url: '/healthz' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toMatchObject({ status: 'ok', mongo: 'up', redis: 'up' });
    await healthyApp.close();

    const degradedApp = await buildApiApp({
      ...deps,
      checkReadiness: async () => ({ mongo: true, redis: false }),
    });
    const failRes = await degradedApp.inject({ method: 'GET', url: '/healthz' });
    expect(failRes.statusCode).toBe(503);
    expect(failRes.json()).toMatchObject({ status: 'degraded', mongo: 'up', redis: 'down' });
    await degradedApp.close();
  });

  it('enforces strict CORS allowlist and rejects untrusted origins', async () => {
    const { deps } = createCompositionTestDeps();
    const app = await buildApiApp(deps);

    const allowed = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/workspaces',
      headers: { origin: 'https://app.intelliviaai.com' },
    });
    expect(allowed.statusCode).toBe(204);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://app.intelliviaai.com');

    const rejected = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'https://evil.example' },
    });
    expect(rejected.statusCode).toBe(403);
    await app.close();
  });

  it('fails closed on all protected /api/v1/* and /api/* routes while permitting public legacy intake', async () => {
    const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
    const app = await buildApiApp(deps);

    const protectedRequests: Array<{ method: 'GET' | 'POST'; url: string }> = [
      { method: 'GET', url: '/api/v1/workspaces' },
      { method: 'GET', url: '/api/v1/industry-packs' },
      { method: 'GET', url: '/api/v1/brand-kit' },
      { method: 'GET', url: '/api/v1/subjects' },
      { method: 'GET', url: '/api/v1/integrations' },
      { method: 'GET', url: '/api/v1/billing/summary' },
      { method: 'GET', url: '/api/v1/social/posts' },
      { method: 'POST', url: '/api/v1/ai/copy' },
      { method: 'POST', url: '/api/v1/messaging/send' },
      { method: 'POST', url: '/api/v1/compliance/dsar/export' },
      { method: 'GET', url: '/api/leads' },
    ];

    for (const req of protectedRequests) {
      const res = await app.inject({ method: req.method, url: req.url });
      expect(res.statusCode).toBe(401);
    }

    const publicLead = await app.inject({
      method: 'POST',
      url: '/api/leads',
      payload: {
        name: 'Smoke Lead',
        email: 'smoke@example.com',
        message: 'Testing mounted legacy intake',
      },
    });
    expect(publicLead.statusCode).toBe(201);

    const token = await signAccessToken(
      { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    );
    const summaryRes = await app.inject({
      method: 'GET',
      url: '/api/v1/billing/summary',
      headers: {
        authorization: `Bearer ${token}`,
        'x-workspace-id': workspaceId,
      },
    });
    expect(summaryRes.statusCode).toBe(200);
    expect(summaryRes.json()).toMatchObject({
      organizationId: orgId,
      gateway: 'stripe',
      currency: 'GBP',
      creditBalance: 500,
    });

    await app.close();
  });
});
