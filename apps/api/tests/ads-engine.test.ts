import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import { AdCampaignModel } from '../src/models/ad-campaign.model.js';
import { AdMetricsDailyModel } from '../src/models/ad-metrics-daily.model.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { configureAuthGuard, signAccessToken } from '../src/plugins/auth-guard.js';
import { createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';
import {
  IntegrationsService,
  type IntegrationStore,
  type StoredWorkspaceIntegration,
} from '../src/modules/integrations/integrations.service.js';
import { InMemorySocialPostStore } from '../src/modules/social/social-post.store.js';
import {
  CreditLedgerService,
  InMemoryAtomicCreditStore,
} from '../src/modules/billing/credit-ledger.service.js';
import { BillingRouterService } from '../src/modules/billing/billing-router.service.js';
import { InMemoryBillingStore } from '../src/modules/billing/billing.store.js';
import { registerBillingRoutes } from '../src/modules/billing/billing.routes.js';
import type { EnqueueOutboxEventInput } from '../src/models/outbox-event.model.js';
import { AdsService, AdsError } from '../src/modules/ads/ads.service.js';
import { InMemoryAdsStore, MongoAdsStore } from '../src/modules/ads/ads.store.js';
import { registerAdsRoutes } from '../src/modules/ads/ads.routes.js';

const TEST_VAULT_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function createInMemoryIntegrationStore(): IntegrationStore {
  const items = new Map<string, StoredWorkspaceIntegration>();
  return {
    async listByWorkspace(workspaceId, options) {
      return [...items.values()].filter(
        (i) => i.workspaceId === workspaceId && (!options?.provider || i.provider === options.provider)
      );
    },
    async findById(workspaceId, integrationId) {
      const found = items.get(integrationId);
      return found && found.workspaceId === workspaceId ? found : null;
    },
    async findByProvider(workspaceId, provider, options) {
      return [...items.values()].filter(
        (i) =>
          i.workspaceId === workspaceId &&
          i.provider === provider &&
          (!options?.status || i.status === options.status)
      );
    },
    async create(input) {
      const id = new mongoose.Types.ObjectId().toHexString();
      const now = new Date();
      const record: StoredWorkspaceIntegration = { ...input, id, createdAt: now, updatedAt: now };
      items.set(id, record);
      return record;
    },
    async updateHealth(workspaceId, integrationId, update) {
      const found = items.get(integrationId);
      if (!found || found.workspaceId !== workspaceId) return null;
      found.healthStatus = update.healthStatus;
      found.lastCheckedAt = update.lastCheckedAt;
      found.lastError = update.lastError;
      return found;
    },
    async deleteById(workspaceId, integrationId) {
      const found = items.get(integrationId);
      if (!found || found.workspaceId !== workspaceId) return false;
      return items.delete(integrationId);
    },
  };
}

describe('Paid Ads Engine (Models, AdsService, CPA Guardrails & Routes)', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
  });

  function setupHarness() {
    const authStore = createInMemoryAuthStore();
    const uk = getRegulationProfile('GB');
    const orgId = new mongoose.Types.ObjectId().toHexString();
    const wsAId = new mongoose.Types.ObjectId().toHexString();
    const wsBId = new mongoose.Types.ObjectId().toHexString();
    const managerId = new mongoose.Types.ObjectId().toHexString();
    const creatorId = new mongoose.Types.ObjectId().toHexString();

    authStore.seedOrganization({
      id: orgId,
      name: 'Intellivia Ads Org',
      slug: 'intellivia-ads-org',
      dataRegion: uk.dataRegion,
      billingCountry: 'GB',
      primaryCurrency: 'GBP',
      creditBalance: 500,
      status: 'active',
      ownerUserId: managerId,
    });
    authStore.seedWorkspace({
      id: wsAId,
      organizationId: orgId,
      name: 'Workspace A',
      slug: 'ws-a',
      country: 'GB',
      currency: 'GBP',
      timezone: uk.defaultTimezone,
      locale: uk.defaultLocale,
      dataRegion: uk.dataRegion,
      status: 'active',
    });
    authStore.seedWorkspace({
      id: wsBId,
      organizationId: orgId,
      name: 'Workspace B',
      slug: 'ws-b',
      country: 'GB',
      currency: 'GBP',
      timezone: uk.defaultTimezone,
      locale: uk.defaultLocale,
      dataRegion: uk.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgId,
      workspaceId: wsAId,
      userId: managerId,
      role: 'MARKETING_MANAGER',
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgId,
      workspaceId: wsAId,
      userId: creatorId,
      role: 'CREATOR',
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgId,
      workspaceId: wsBId,
      userId: managerId,
      role: 'MARKETING_MANAGER',
      status: 'active',
    });

    const integrationsService = new IntegrationsService({
      vaultMasterKey: TEST_VAULT_KEY,
      store: createInMemoryIntegrationStore(),
    });
    const creditStore = new InMemoryAtomicCreditStore({ [orgId]: 500 });
    const creditLedger = new CreditLedgerService(creditStore);
    const billingService = new BillingRouterService({
      billingStore: new InMemoryBillingStore({
        [orgId]: { billingCountry: 'GB', primaryCurrency: 'GBP', status: 'active' },
      }),
      creditLedger,
      webBaseUrl: 'https://app.intelliviaai.com',
    });

    const adsStore = new InMemoryAdsStore();
    const socialPostStore = new InMemorySocialPostStore();
    const outboxEvents: EnqueueOutboxEventInput[] = [];

    const adsService = new AdsService({
      store: adsStore,
      socialPostStore,
      integrationsService,
      enqueueOutbox: async (event) => {
        outboxEvents.push(event);
        return event;
      },
    });

    return {
      authStore,
      orgId,
      wsAId,
      wsBId,
      managerId,
      creatorId,
      integrationsService,
      creditStore,
      billingService,
      adsStore,
      socialPostStore,
      outboxEvents,
      adsService,
    };
  }

  async function buildAdsTestApp(harness: ReturnType<typeof setupHarness>) {
    const app = Fastify({ logger: false });
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: (input) => harness.authStore.resolveMembership(input),
    });
    registerAdsRoutes(app, { adsService: harness.adsService });
    registerBillingRoutes(app, { billingService: harness.billingService });
    await app.ready();
    appsToClose.push(app);
    return app;
  }

  it('attaches tenantPlugin and enforces model indexes & cross-field validations', async () => {
    await expect(AdCampaignModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(AdCampaignModel.aggregate([{ $group: { _id: '$status' } }])).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(AdMetricsDailyModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(
      AdMetricsDailyModel.aggregate([{ $group: { _id: '$dateKey' } }])
    ).rejects.toBeInstanceOf(MissingTenantScopeError);

    const indexes = AdMetricsDailyModel.schema.indexes();
    const hasUniqueDailyIndex = indexes.some(
      ([keys, opts]) =>
        keys.workspaceId === 1 &&
        keys.platform === 1 &&
        keys.externalCampaignId === 1 &&
        keys.dateKey === 1 &&
        opts?.unique === true
    );
    expect(hasUniqueDailyIndex).toBe(true);

    const baseCampaign = {
      workspaceId: new mongoose.Types.ObjectId(),
      organizationId: new mongoose.Types.ObjectId(),
      platform: 'meta_ads',
      name: 'Schema Validation Campaign',
      objective: 'LEAD_GENERATION',
      currency: 'GBP',
      dailyBudgetMinor: 5000,
      targetCountries: ['GB'],
    };

    const badAge = new AdCampaignModel({
      ...baseCampaign,
      targeting: { ageMin: 45, ageMax: 25 },
    });
    await expect(badAge.validate()).rejects.toThrow(/ageMax/i);

    const badDates = new AdCampaignModel({
      ...baseCampaign,
      startAt: new Date('2027-02-10T00:00:00Z'),
      endAt: new Date('2027-02-09T00:00:00Z'),
    });
    await expect(badDates.validate()).rejects.toThrow(/endAt/i);

    const badBudget = new AdCampaignModel({
      ...baseCampaign,
      dailyBudgetMinor: 5000,
      lifetimeBudgetMinor: 4000,
    });
    await expect(badBudget.validate()).rejects.toThrow(/lifetimeBudgetMinor/i);
  });

  it('fails closed 412 INTEGRATION_NOT_CONFIGURED when ad platform integration is missing', async () => {
    const { orgId, wsAId, managerId, adsService, outboxEvents } = setupHarness();

    await expect(
      adsService.createCampaign(
        { workspaceId: wsAId, organizationId: orgId, userId: managerId },
        {
          platform: 'meta_ads',
          name: 'Spring Dental Leads',
          objective: 'LEAD_GENERATION',
          currency: 'GBP',
          dailyBudgetMinor: 5000,
          targetCountries: ['GB'],
        }
      )
    ).rejects.toMatchObject({
      statusCode: 412,
      code: 'INTEGRATION_NOT_CONFIGURED',
    });
    expect(outboxEvents).toHaveLength(0);
  });

  it('validates cross-field rules in service and creates LAUNCH_QUEUED campaign without touching CreditLedger', async () => {
    const { orgId, wsAId, managerId, integrationsService, creditStore, adsService, outboxEvents } =
      setupHarness();

    await integrationsService.createIntegration(wsAId, {
      provider: 'google_ads',
      authMode: 'byo_app_credentials',
      accountExternalId: '123-456-7890',
      secrets: { refreshToken: 'g-refresh', developerToken: 'dev-tok', customerId: '1234567890' },
    });

    await expect(
      adsService.createCampaign(
        { workspaceId: wsAId, organizationId: orgId, userId: managerId },
        {
          platform: 'google_ads',
          name: 'Bad Range Campaign',
          objective: 'TRAFFIC',
          currency: 'GBP',
          dailyBudgetMinor: 3000,
          lifetimeBudgetMinor: 2000,
          targetCountries: ['GB'],
        }
      )
    ).rejects.toBeInstanceOf(AdsError);

    const created = await adsService.createCampaign(
      { workspaceId: wsAId, organizationId: orgId, userId: managerId },
      {
        platform: 'google_ads',
        name: 'UK Search Campaign',
        objective: 'LEAD_GENERATION',
        currency: 'GBP',
        dailyBudgetMinor: 5000,
        lifetimeBudgetMinor: 35000,
        maxCpaMinor: 1500,
        targetCountries: ['GB'],
        targeting: { ageMin: 25, ageMax: 54, keywords: ['private dentist london'] },
        creative: {
          headline: 'Book Your Smile Consultation',
          primaryText: 'Same-week appointments in Central London.',
          landingUrl: 'https://clinic.example.com/book',
        },
        startAt: '2027-02-01T09:00:00Z',
        endAt: '2027-02-15T09:00:00Z',
      }
    );

    expect(created.status).toBe('LAUNCH_QUEUED');
    expect(created.platform).toBe('google_ads');
    expect(created.latestMetrics).toEqual({
      spendMinor: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      revenueMinor: 0,
      cpcMinor: 0,
      cpmMinor: 0,
      ctrPercent: 0,
      cplMinor: 0,
      roas: 0,
    });
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0]).toMatchObject({
      workspaceId: wsAId,
      organizationId: orgId,
      eventType: 'ads.campaign.launch',
      aggregateType: 'AdCampaign',
      aggregateId: created.id,
    });
    expect(await creditStore.getBalance(orgId)).toBe(500);
  });

  it('boostOrganicPost rejects non-PUBLISHED or unverified posts (409) and clones published creative cleanly', async () => {
    const {
      orgId,
      wsAId,
      managerId,
      integrationsService,
      socialPostStore,
      creditStore,
      adsService,
      outboxEvents,
    } = setupHarness();

    await integrationsService.createIntegration(wsAId, {
      provider: 'meta_ads',
      authMode: 'system_user_token',
      accountExternalId: 'act_998877',
      secrets: { accessToken: 'meta-sys-token', adAccountId: 'act_998877' },
    });

    const draftPost = await socialPostStore.create({
      workspaceId: wsAId,
      organizationId: orgId,
      title: 'Draft Post',
      caption: 'Not published yet',
      hashtags: ['#launch'],
      mediaUrls: ['https://cdn.example.com/draft.jpg'],
      aspectRatio: '1:1',
      isAiGenerated: false,
      targets: [{ provider: 'meta_ig', integrationId: 'int-ig-1', status: 'PENDING' }],
      state: 'DRAFT',
      reconciliationRequired: false,
    });

    await expect(
      adsService.boostOrganicPost(
        { workspaceId: wsAId, organizationId: orgId, userId: managerId },
        {
          socialPostId: draftPost.id,
          platform: 'meta_ads',
          currency: 'GBP',
          dailyBudgetMinor: 2500,
          targetCountries: ['GB'],
        }
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    const linkedinOnlyPublished = await socialPostStore.create({
      workspaceId: wsAId,
      organizationId: orgId,
      title: 'B2B Case Study',
      caption: 'Published on LinkedIn only',
      hashtags: [],
      mediaUrls: ['https://cdn.example.com/li.jpg'],
      aspectRatio: '16:9',
      isAiGenerated: false,
      targets: [
        {
          provider: 'linkedin',
          integrationId: 'int-li-1',
          status: 'PUBLISHED',
          externalPostId: 'urn:li:share:12345',
        },
      ],
      state: 'PUBLISHED',
      publishedAt: new Date(),
      reconciliationRequired: false,
    });

    await expect(
      adsService.boostOrganicPost(
        { workspaceId: wsAId, organizationId: orgId, userId: managerId },
        {
          socialPostId: linkedinOnlyPublished.id,
          platform: 'meta_ads',
          currency: 'GBP',
          dailyBudgetMinor: 2500,
          targetCountries: ['GB'],
        }
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    const metaPublished = await socialPostStore.create({
      workspaceId: wsAId,
      organizationId: orgId,
      title: 'Summer Glow Treatment',
      caption: 'Book your skin consultation today.',
      hashtags: ['#skincare'],
      mediaUrls: ['https://cdn.example.com/reel.mp4'],
      aspectRatio: '9:16',
      isAiGenerated: false,
      targets: [
        {
          provider: 'meta_ig',
          integrationId: 'int-ig-1',
          status: 'PUBLISHED',
          externalPostId: 'ig_media_777',
        },
      ],
      state: 'PUBLISHED',
      publishedAt: new Date(),
      reconciliationRequired: false,
    });

    const boosted = await adsService.boostOrganicPost(
      { workspaceId: wsAId, organizationId: orgId, userId: managerId },
      {
        socialPostId: metaPublished.id,
        platform: 'meta_ads',
        currency: 'GBP',
        dailyBudgetMinor: 4000,
        durationDays: 7,
        targetCountries: ['GB'],
      }
    );

    expect(boosted.status).toBe('LAUNCH_QUEUED');
    expect(boosted.boostedSocialPostId).toBe(metaPublished.id);
    expect(boosted.creative).toMatchObject({
      headline: 'Summer Glow Treatment',
      primaryText: 'Book your skin consultation today.',
      mediaUrl: 'https://cdn.example.com/reel.mp4',
    });
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0]).toMatchObject({
      eventType: 'ads.campaign.launch',
      aggregateId: boosted.id,
      payload: expect.objectContaining({
        boostedSocialPostId: metaPublished.id,
        externalSourcePostId: 'ig_media_777',
        sourceSocialProvider: 'meta_ig',
      }),
    });
    expect(await creditStore.getBalance(orgId)).toBe(500);
  });

  it('evaluates CPA auto-pause guardrails accurately and prevents duplicate pause events', async () => {
    const { orgId, wsAId, managerId, integrationsService, adsStore, adsService, outboxEvents } =
      setupHarness();

    await integrationsService.createIntegration(wsAId, {
      provider: 'meta_ads',
      authMode: 'system_user_token',
      accountExternalId: 'act_111',
      secrets: { accessToken: 'tok', adAccountId: 'act_111' },
    });

    const campaign = await adsService.createCampaign(
      { workspaceId: wsAId, organizationId: orgId, userId: managerId },
      {
        platform: 'meta_ads',
        name: 'CPA Guardrail Campaign',
        objective: 'LEAD_GENERATION',
        currency: 'GBP',
        dailyBudgetMinor: 10000,
        maxCpaMinor: 2000,
        targetCountries: ['GB'],
      }
    );
    await adsStore.updateById(wsAId, campaign.id, {
      status: 'ACTIVE',
      externalCampaignId: 'ext_cmp_1',
    });
    outboxEvents.length = 0;

    // Spend below 50% of daily budget (4999 < 5000) -> does NOT trigger even if cplMinor > maxCpaMinor
    const belowSpend = await adsService.evaluateAutoPauseRules(wsAId, campaign.id, {
      spendMinor: 4999,
      impressions: 1000,
      clicks: 40,
      conversions: 1,
      revenueMinor: 0,
      cpcMinor: 125,
      cpmMinor: 5000,
      ctrPercent: 4,
      cplMinor: 4999,
      roas: 0,
    });
    expect(belowSpend.status).toBe('ACTIVE');
    expect(outboxEvents).toHaveLength(0);

    // Spend >= 50% (5000) and cplMinor <= maxCpaMinor (2000 <= 2000) -> does NOT trigger
    const atThreshold = await adsService.evaluateAutoPauseRules(wsAId, campaign.id, {
      spendMinor: 6000,
      impressions: 1500,
      clicks: 60,
      conversions: 3,
      revenueMinor: 0,
      cpcMinor: 100,
      cpmMinor: 4000,
      ctrPercent: 4,
      cplMinor: 2000,
      roas: 0,
    });
    expect(atThreshold.status).toBe('ACTIVE');
    expect(outboxEvents).toHaveLength(0);

    // Spend >= 50% (5000) AND cplMinor > maxCpaMinor (2500 > 2000) -> triggers AUTO_PAUSED_CPA
    const triggered = await adsService.evaluateAutoPauseRules(wsAId, campaign.id, {
      spendMinor: 5000,
      impressions: 1400,
      clicks: 50,
      conversions: 2,
      revenueMinor: 0,
      cpcMinor: 100,
      cpmMinor: 3571,
      ctrPercent: 3.57,
      cplMinor: 2500,
      roas: 0,
    });
    expect(triggered.status).toBe('AUTO_PAUSED_CPA');
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0]).toMatchObject({
      eventType: 'ads.campaign.status_update',
      aggregateId: campaign.id,
      payload: expect.objectContaining({
        externalCampaignId: 'ext_cmp_1',
        targetStatus: 'PAUSED',
        campaignStatus: 'AUTO_PAUSED_CPA',
        reason: 'AUTO_PAUSED_CPA',
      }),
    });

    // Re-evaluating when already AUTO_PAUSED_CPA does not enqueue duplicate pause event
    const secondEval = await adsService.evaluateAutoPauseRules(wsAId, campaign.id, {
      spendMinor: 5200,
      impressions: 1450,
      clicks: 52,
      conversions: 2,
      revenueMinor: 0,
      cpcMinor: 100,
      cpmMinor: 3586,
      ctrPercent: 3.59,
      cplMinor: 2600,
      roas: 0,
    });
    expect(secondEval.status).toBe('AUTO_PAUSED_CPA');
    expect(outboxEvents).toHaveLength(1);
  });

  it('enforces RBAC (CREATOR 403 vs MARKETING_MANAGER 201), status toggling, and zero Organization credit deduction over HTTP', async () => {
    const harness = setupHarness();
    await harness.integrationsService.createIntegration(harness.wsAId, {
      provider: 'linkedin_ads',
      authMode: 'byo_app_credentials',
      accountExternalId: 'urn:li:sponsoredAccount:9001',
      secrets: { accessToken: 'li-ads-token', adAccountId: '9001' },
    });

    const app = await buildAdsTestApp(harness);
    const creatorToken = await signAccessToken(
      { userId: harness.creatorId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );
    const managerToken = await signAccessToken(
      { userId: harness.managerId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );

    const payload = {
      platform: 'linkedin_ads',
      name: 'B2B CFO Outreach',
      objective: 'LEAD_GENERATION',
      currency: 'GBP',
      dailyBudgetMinor: 7500,
      maxCpaMinor: 3000,
      targetCountries: ['GB'],
    };

    const unauthRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ads/campaigns',
      payload,
    });
    expect(unauthRes.statusCode).toBe(401);

    const creatorCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ads/campaigns',
      headers: {
        authorization: `Bearer ${creatorToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload,
    });
    expect(creatorCreateRes.statusCode).toBe(403);

    const creatorReadRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ads/campaigns',
      headers: {
        authorization: `Bearer ${creatorToken}`,
        'x-workspace-id': harness.wsAId,
      },
    });
    expect(creatorReadRes.statusCode).toBe(200);
    expect(creatorReadRes.json().campaigns).toEqual([]);

    const managerCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ads/campaigns',
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload,
    });
    expect(managerCreateRes.statusCode).toBe(201);
    const createdCampaign = managerCreateRes.json().campaign;
    expect(createdCampaign.status).toBe('LAUNCH_QUEUED');
    expect(harness.outboxEvents).toHaveLength(1);
    expect(harness.outboxEvents[0].eventType).toBe('ads.campaign.launch');

    // Cross-workspace access denied/isolated (404)
    const wsBGetRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ads/campaigns/${createdCampaign.id}`,
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsBId,
      },
    });
    expect(wsBGetRes.statusCode).toBe(404);

    // Toggle status fails on LAUNCH_QUEUED (409), succeeds once ACTIVE
    const invalidToggleRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/ads/campaigns/${createdCampaign.id}/status`,
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: { status: 'PAUSED' },
    });
    expect(invalidToggleRes.statusCode).toBe(409);

    await harness.adsStore.updateById(harness.wsAId, createdCampaign.id, {
      status: 'ACTIVE',
      externalCampaignId: 'li_cmp_9001',
    });

    const pauseRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/ads/campaigns/${createdCampaign.id}/status`,
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: { status: 'PAUSED', reason: 'Weekend pause' },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(pauseRes.json().campaign.status).toBe('PAUSED');
    expect(harness.outboxEvents.at(-1)).toMatchObject({
      eventType: 'ads.campaign.status_update',
      aggregateId: createdCampaign.id,
      payload: expect.objectContaining({
        targetStatus: 'PAUSED',
        reason: 'Weekend pause',
      }),
    });

    // Credit balance must remain 500
    const billingRes = await app.inject({
      method: 'GET',
      url: '/api/v1/billing/summary',
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
    });
    expect(billingRes.statusCode).toBe(200);
    expect(billingRes.json().creditBalance).toBe(500);
  });

  it('supports HTTP boost, campaign metrics retrieval, integrationId provider verification, and AUTO_PAUSED_CPA resume', async () => {
    const harness = setupHarness();
    const metaInt = await harness.integrationsService.createIntegration(harness.wsAId, {
      provider: 'meta_ads',
      authMode: 'system_user_token',
      accountExternalId: 'act_555',
      secrets: { accessToken: 'meta-tok', adAccountId: 'act_555' },
    });
    const googleInt = await harness.integrationsService.createIntegration(harness.wsAId, {
      provider: 'google_ads',
      authMode: 'byo_app_credentials',
      accountExternalId: '999-000-1111',
      secrets: { refreshToken: 'g-ref', developerToken: 'dev', customerId: '9990001111' },
    });

    const publishedPost = await harness.socialPostStore.create({
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      title: 'Clinic Open Day',
      caption: 'Join us this Saturday.',
      hashtags: [],
      mediaUrls: ['https://cdn.example.com/open-day.png'],
      aspectRatio: '1:1',
      isAiGenerated: false,
      targets: [
        {
          provider: 'meta_fb',
          integrationId: 'fb-page-1',
          status: 'PUBLISHED',
          externalPostId: 'fb_post_123',
        },
      ],
      state: 'PUBLISHED',
      publishedAt: new Date(),
      reconciliationRequired: false,
    });

    const app = await buildAdsTestApp(harness);
    const creatorToken = await signAccessToken(
      { userId: harness.creatorId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );
    const managerToken = await signAccessToken(
      { userId: harness.managerId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );

    // Mismatched integrationId (google_ads ID passed for meta_ads campaign) -> 412
    const mismatchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ads/campaigns',
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: {
        platform: 'meta_ads',
        integrationId: googleInt.id,
        name: 'Wrong Integration',
        objective: 'TRAFFIC',
        currency: 'GBP',
        dailyBudgetMinor: 3000,
        targetCountries: ['GB'],
      },
    });
    expect(mismatchRes.statusCode).toBe(412);
    expect(mismatchRes.json().code).toBe('INTEGRATION_NOT_CONFIGURED');

    // CREATOR cannot boost
    const creatorBoostRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ads/boost',
      headers: {
        authorization: `Bearer ${creatorToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: {
        socialPostId: publishedPost.id,
        platform: 'meta_ads',
        integrationId: metaInt.id,
        currency: 'GBP',
        dailyBudgetMinor: 3000,
        targetCountries: ['GB'],
      },
    });
    expect(creatorBoostRes.statusCode).toBe(403);

    // MARKETING_MANAGER boosts post -> 201
    const boostRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ads/boost',
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: {
        socialPostId: publishedPost.id,
        platform: 'meta_ads',
        integrationId: metaInt.id,
        currency: 'GBP',
        dailyBudgetMinor: 3000,
        maxCpaMinor: 1000,
        targetCountries: ['GB'],
      },
    });
    expect(boostRes.statusCode).toBe(201);
    const boosted = boostRes.json().campaign;

    await harness.adsStore.updateById(harness.wsAId, boosted.id, {
      status: 'ACTIVE',
      externalCampaignId: 'meta_cmp_555',
    });
    await harness.adsStore.upsertDailyMetrics({
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      adCampaignId: boosted.id,
      platform: 'meta_ads',
      externalCampaignId: 'meta_cmp_555',
      dateKey: '2027-01-01',
      currency: 'GBP',
      spendMinor: 2000,
      impressions: 500,
      clicks: 20,
      conversions: 1,
      revenueMinor: 0,
      cpcMinor: 100,
      cpmMinor: 4000,
      ctrPercent: 4,
      cplMinor: 2000,
      roas: 0,
    });

    await harness.adsService.evaluateAutoPauseRules(harness.wsAId, boosted.id, {
      spendMinor: 2000,
      impressions: 500,
      clicks: 20,
      conversions: 1,
      revenueMinor: 0,
      cpcMinor: 100,
      cpmMinor: 4000,
      ctrPercent: 4,
      cplMinor: 2000,
      roas: 0,
    });

    const metricsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ads/campaigns/${boosted.id}/metrics`,
      headers: {
        authorization: `Bearer ${creatorToken}`,
        'x-workspace-id': harness.wsAId,
      },
    });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.json().latestMetrics.cplMinor).toBe(2000);
    expect(metricsRes.json().dailyMetrics).toHaveLength(1);

    // Manager manually resumes AUTO_PAUSED_CPA -> ACTIVE
    const resumeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/ads/campaigns/${boosted.id}/status`,
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: { status: 'ACTIVE' },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json().campaign.status).toBe('ACTIVE');
  });

  it('MongoAdsStore emits $unset pauseReason on undefined and POST /api/v1/ads/campaigns rejects malformed subjectId with 400', async () => {
    const wsId = new mongoose.Types.ObjectId().toHexString();
    const orgId = new mongoose.Types.ObjectId().toHexString();
    const cmpId = new mongoose.Types.ObjectId().toHexString();
    const now = new Date();

    const fakeDoc = {
      _id: new mongoose.Types.ObjectId(cmpId),
      workspaceId: new mongoose.Types.ObjectId(wsId),
      organizationId: new mongoose.Types.ObjectId(orgId),
      platform: 'meta_ads',
      name: 'Spy Campaign',
      objective: 'LEAD_GENERATION',
      currency: 'GBP',
      dailyBudgetMinor: 5000,
      targetCountries: ['GB'],
      targeting: { interests: [], keywords: [] },
      creative: {},
      status: 'ACTIVE',
      latestMetrics: {
        spendMinor: 0,
        impressions: 0,
        clicks: 0,
        conversions: 0,
        revenueMinor: 0,
        cpcMinor: 0,
        cpmMinor: 0,
        ctrPercent: 0,
        cplMinor: 0,
        roas: 0,
      },
      createdAt: now,
      updatedAt: now,
    };

    const findOneAndUpdateSpy = vi
      .spyOn(AdCampaignModel, 'findOneAndUpdate')
      .mockImplementation(() => ({ lean: async () => fakeDoc }) as unknown as ReturnType<typeof AdCampaignModel.findOneAndUpdate>);

    const mongoStore = new MongoAdsStore();
    await mongoStore.updateById(wsId, cmpId, {
      status: 'ACTIVE',
      pauseReason: undefined,
    });
    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(1);
    const updateByIdArg = findOneAndUpdateSpy.mock.calls[0]?.[1] as Record<string, Record<string, unknown>>;
    expect(updateByIdArg.$set).toEqual({ status: 'ACTIVE' });
    expect(updateByIdArg.$set).not.toHaveProperty('pauseReason');
    expect(updateByIdArg.$unset).toEqual({ pauseReason: 1 });

    await mongoStore.updateByIdIfStatus(wsId, cmpId, 'PAUSED', {
      status: 'ACTIVE',
      pauseReason: undefined,
    });
    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(2);
    const updateIfStatusArg = findOneAndUpdateSpy.mock.calls[1]?.[1] as Record<string, Record<string, unknown>>;
    expect(updateIfStatusArg.$set).toEqual({ status: 'ACTIVE' });
    expect(updateIfStatusArg.$set).not.toHaveProperty('pauseReason');
    expect(updateIfStatusArg.$unset).toEqual({ pauseReason: 1 });

    const harness = setupHarness();
    await harness.integrationsService.createIntegration(harness.wsAId, {
      provider: 'meta_ads',
      authMode: 'system_user_token',
      accountExternalId: 'act_777',
      secrets: { accessToken: 'tok-777', adAccountId: 'act_777' },
    });
    const app = await buildAdsTestApp(harness);
    const managerToken = await signAccessToken(
      { userId: harness.managerId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );

    const badSubjectRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ads/campaigns',
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: {
        platform: 'meta_ads',
        subjectId: 'subj-1',
        name: 'Malformed Subject Campaign',
        objective: 'LEAD_GENERATION',
        currency: 'GBP',
        dailyBudgetMinor: 4000,
        targetCountries: ['GB'],
      },
    });
    expect(badSubjectRes.statusCode).toBe(400);
    expect(badSubjectRes.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: 'Invalid subjectId',
    });

    const validSubjectId = new mongoose.Types.ObjectId().toHexString();
    const okSubjectRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ads/campaigns',
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: {
        platform: 'meta_ads',
        subjectId: validSubjectId,
        name: 'Valid Subject Campaign',
        objective: 'LEAD_GENERATION',
        currency: 'GBP',
        dailyBudgetMinor: 4000,
        targetCountries: ['GB'],
      },
    });
    expect(okSubjectRes.statusCode).toBe(201);
    expect(okSubjectRes.json().campaign.subjectId).toBe(validSubjectId);
  });
});
