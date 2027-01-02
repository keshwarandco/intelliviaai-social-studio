import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import { AttributionTouchpointModel } from '../src/models/attribution-touchpoint.model.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { configureAuthGuard, signAccessToken } from '../src/plugins/auth-guard.js';
import { createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';
import {
  IntegrationsService,
  type IntegrationStore,
  type StoredWorkspaceIntegration,
} from '../src/modules/integrations/integrations.service.js';
import {
  ConversionsService,
  InMemoryConversionEventStore,
} from '../src/modules/conversions/conversions.service.js';
import {
  FunnelsService,
  InMemoryFunnelsStore,
} from '../src/modules/funnels/funnels.service.js';
import {
  AttributionService,
  InMemoryAttributionStore,
} from '../src/modules/attribution/attribution.service.js';
import { registerAttributionRoutes } from '../src/modules/attribution/attribution.routes.js';
import {
  createAttributionService,
  createFunnelsService,
} from '../src/config/server-phase3-wiring.js';
import { buildApiApp } from '../src/app.js';
import {
  createCompositionTestDeps,
  TEST_JWT_SECRET as COMPOSITION_JWT_SECRET,
} from './helpers/composition-deps.js';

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

describe('Multi-Touch Attribution BI Engine & Funnel/Conversion Wiring', () => {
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
    const analystId = new mongoose.Types.ObjectId().toHexString();
    const inboxAgentId = new mongoose.Types.ObjectId().toHexString();

    authStore.seedOrganization({
      id: orgId,
      name: 'Intellivia Attribution Org',
      slug: 'intellivia-attr-org',
      dataRegion: uk.dataRegion,
      billingCountry: 'GB',
      primaryCurrency: 'GBP',
      creditBalance: 1000,
      status: 'active',
      ownerUserId: managerId,
    });
    authStore.seedWorkspace({
      id: wsAId,
      organizationId: orgId,
      name: 'Workspace A',
      slug: 'ws-a-attr',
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
      slug: 'ws-b-attr',
      country: 'GB',
      currency: 'GBP',
      timezone: uk.defaultTimezone,
      locale: uk.defaultLocale,
      dataRegion: uk.dataRegion,
      status: 'active',
    });
    for (const [id, email, name, role] of [
      [managerId, 'manager@attr.test', 'Manager', 'MARKETING_MANAGER'],
      [analystId, 'analyst@attr.test', 'Analyst', 'ANALYST_READONLY'],
      [inboxAgentId, 'agent@attr.test', 'Agent', 'INBOX_AGENT'],
    ] as const) {
      authStore.seedUser({
        id,
        email,
        passwordHash: 'not-used',
        name,
        defaultOrganizationId: orgId,
        defaultWorkspaceId: wsAId,
        status: 'active',
      });
      authStore.seedMembership({
        organizationId: orgId,
        workspaceId: wsAId,
        userId: id,
        role,
        status: 'active',
      });
    }

    const conversionStore = new InMemoryConversionEventStore();
    const attributionStore = new InMemoryAttributionStore({
      workspaceCurrencies: { [wsAId]: 'GBP', [wsBId]: 'GBP' },
      conversionStore,
    });
    const attributionService = new AttributionService({ store: attributionStore });
    const integrationsService = new IntegrationsService({
      vaultMasterKey: TEST_VAULT_KEY,
      store: createInMemoryIntegrationStore(),
    });
    const conversionsService = new ConversionsService({
      store: conversionStore,
      integrationsService,
      getWorkspaceCurrency: async () => 'GBP',
      enqueueOutbox: async () => ({}),
      recordAttributionTouchpoint: (tp) => attributionService.recordTouchpoint(tp),
      now: () => new Date('2027-01-15T12:00:00.000Z'),
    });
    const funnelsStore = new InMemoryFunnelsStore({ defaultWorkspaceCountry: 'GB' });
    const funnelsService = new FunnelsService({
      store: funnelsStore,
      recordAttributionTouchpoint: (tp) => attributionService.recordTouchpoint(tp),
      recordConversionEvent: async (input) => {
        const res = await conversionsService.recordAndQueueConversion(
          { workspaceId: input.workspaceId, organizationId: input.organizationId },
          {
            ...input,
            skipAttributionTouchpoint: true,
          }
        );
        return { conversionId: res.conversion.id };
      },
      now: () => new Date('2027-01-15T12:00:00.500Z'),
    });

    return {
      authStore,
      orgId,
      wsAId,
      wsBId,
      managerId,
      analystId,
      inboxAgentId,
      conversionStore,
      attributionStore,
      attributionService,
      conversionsService,
      funnelsService,
    };
  }

  async function buildTestApp(harness: ReturnType<typeof setupHarness>) {
    const app = Fastify({ logger: false });
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: (input) => harness.authStore.resolveMembership(input),
    });
    registerAttributionRoutes(app, { attributionService: harness.attributionService });
    await app.ready();
    appsToClose.push(app);
    return app;
  }

  it('enforces tenantPlugin fail-closed guards on AttributionTouchpointModel', async () => {
    await expect(AttributionTouchpointModel.find({})).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(AttributionTouchpointModel.findOne({ channel: 'seo' })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(AttributionTouchpointModel.countDocuments({})).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(
      AttributionTouchpointModel.aggregate([{ $group: { _id: '$channel', count: { $sum: 1 } } }])
    ).rejects.toBeInstanceOf(MissingTenantScopeError);
  });

  it('enforces auth, analytics:read RBAC, touchpoint write RBAC, and inverted date range validation', async () => {
    const harness = setupHarness();
    const app = await buildTestApp(harness);

    const unauthSummary = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary',
    });
    expect(unauthSummary.statusCode).toBe(401);

    const unauthTouch = await app.inject({
      method: 'POST',
      url: '/api/v1/attribution/touchpoints',
      payload: { channel: 'seo', touchpointType: 'organic_search' },
    });
    expect(unauthTouch.statusCode).toBe(401);

    const agentToken = await signAccessToken(
      { userId: harness.inboxAgentId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );
    const agentRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary',
      headers: { authorization: `Bearer ${agentToken}`, 'x-workspace-id': harness.wsAId },
    });
    expect(agentRes.statusCode).toBe(403);

    const analystToken = await signAccessToken(
      { userId: harness.analystId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );
    const analystRead = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary',
      headers: { authorization: `Bearer ${analystToken}`, 'x-workspace-id': harness.wsAId },
    });
    expect(analystRead.statusCode).toBe(200);

    const analystWrite = await app.inject({
      method: 'POST',
      url: '/api/v1/attribution/touchpoints',
      headers: { authorization: `Bearer ${analystToken}`, 'x-workspace-id': harness.wsAId },
      payload: { channel: 'seo', touchpointType: 'organic_search' },
    });
    expect(analystWrite.statusCode).toBe(403);

    const managerToken = await signAccessToken(
      { userId: harness.managerId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );
    const invertedRange = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary?from=2027-01-20T00:00:00Z&to=2027-01-10T00:00:00Z',
      headers: { authorization: `Bearer ${managerToken}`, 'x-workspace-id': harness.wsAId },
    });
    expect(invertedRange.statusCode).toBe(400);

    const crossWs = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary',
      headers: { authorization: `Bearer ${managerToken}`, 'x-workspace-id': harness.wsBId },
    });
    expect(crossWs.statusCode).toBe(403);
  });

  it('computes exact First-Touch, Last-Touch, and Linear minor-unit conservation with Paid vs Organic split', async () => {
    const harness = setupHarness();
    const app = await buildTestApp(harness);
    const managerToken = await signAccessToken(
      { userId: harness.managerId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );

    const contact1 = new mongoose.Types.ObjectId().toHexString();
    const contact2 = new mongoose.Types.ObjectId().toHexString();
    const camp1 = new mongoose.Types.ObjectId().toHexString();

    // Contact 1 journey: meta_ads (paid) -> email (organic) -> seo (organic), converts for 10000 GBP minor
    const touchpoints = [
      {
        contactId: contact1,
        touchpointType: 'ad_click',
        channel: 'meta_ads',
        adCampaignId: camp1,
        utmSource: 'meta_ads',
        utmMedium: 'cpc',
        occurredAt: '2027-01-10T10:00:00.000Z',
      },
      {
        contactId: contact1,
        touchpointType: 'email_click',
        channel: 'email',
        utmSource: 'email',
        utmMedium: 'newsletter',
        occurredAt: '2027-01-10T11:00:00.000Z',
      },
      {
        contactId: contact1,
        touchpointType: 'organic_search',
        channel: 'seo',
        utmSource: 'seo',
        utmMedium: 'organic',
        occurredAt: '2027-01-10T12:00:00.000Z',
      },
      // Contact 2 journey: meta_ads (paid) -> seo (organic) -> email (organic), converts for 101 GBP minor (tests remainder!)
      {
        contactId: contact2,
        touchpointType: 'ad_click',
        channel: 'meta_ads',
        adCampaignId: camp1,
        utmSource: 'meta_ads',
        utmMedium: 'cpc',
        occurredAt: '2027-01-11T09:00:00.000Z',
      },
      {
        contactId: contact2,
        touchpointType: 'organic_search',
        channel: 'seo',
        utmSource: 'seo',
        utmMedium: 'organic',
        occurredAt: '2027-01-11T10:00:00.000Z',
      },
      {
        contactId: contact2,
        touchpointType: 'email_click',
        channel: 'email',
        utmSource: 'email',
        utmMedium: 'newsletter',
        occurredAt: '2027-01-11T11:00:00.000Z',
      },
    ];

    for (const tp of touchpoints) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/attribution/touchpoints',
        headers: { authorization: `Bearer ${managerToken}`, 'x-workspace-id': harness.wsAId },
        payload: tp,
      });
      expect(res.statusCode).toBe(201);
    }

    await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      {
        idempotencyKey: 'conv-c1',
        source: 'checkout_payment',
        eventName: 'Purchase',
        eventTimeUnix: Math.floor(new Date('2027-01-10T12:30:00.000Z').getTime() / 1000),
        valueMinor: 10000,
        currency: 'GBP',
        contactId: contact1,
      }
    );
    await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      {
        idempotencyKey: 'conv-c2',
        source: 'checkout_payment',
        eventName: 'Purchase',
        eventTimeUnix: Math.floor(new Date('2027-01-11T12:00:00.000Z').getTime() / 1000),
        valueMinor: 101,
        currency: 'GBP',
        contactId: contact2,
      }
    );

    // Seed workspace B data to verify tenant isolation
    await harness.attributionService.recordTouchpoint({
      workspaceId: harness.wsBId,
      organizationId: harness.orgId,
      touchpointType: 'ad_click',
      channel: 'tiktok_ads',
      occurredAt: new Date('2027-01-11T10:00:00.000Z'),
    });
    await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsBId, organizationId: harness.orgId },
      {
        idempotencyKey: 'conv-wsb',
        source: 'checkout_payment',
        eventName: 'Purchase',
        eventTimeUnix: Math.floor(new Date('2027-01-11T12:00:00.000Z').getTime() / 1000),
        valueMinor: 77777,
        currency: 'GBP',
      }
    );

    // First-Touch
    const firstRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary?model=first_touch',
      headers: { authorization: `Bearer ${managerToken}`, 'x-workspace-id': harness.wsAId },
    });
    expect(firstRes.statusCode).toBe(200);
    const firstBody = firstRes.json();
    expect(firstBody.currency).toBe('GBP');
    expect(firstBody.totalRevenueMinor).toBe(10101);
    expect(firstBody.conversionsCount).toBe(2);
    expect(firstBody.paidPipelineMinor).toBe(10101);
    expect(firstBody.organicPipelineMinor).toBe(0);
    expect(firstBody.channelBreakdown.find((c: { channel: string }) => c.channel === 'meta_ads'))
      .toMatchObject({
        touches: 2,
        attributedConversions: 2,
        attributedRevenueMinor: 10101,
      });

    // Last-Touch
    const lastRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary?model=last_touch',
      headers: { authorization: `Bearer ${managerToken}`, 'x-workspace-id': harness.wsAId },
    });
    expect(lastRes.statusCode).toBe(200);
    const lastBody = lastRes.json();
    expect(lastBody.totalRevenueMinor).toBe(10101);
    expect(lastBody.paidPipelineMinor).toBe(0);
    expect(lastBody.organicPipelineMinor).toBe(10101);
    expect(lastBody.channelBreakdown.find((c: { channel: string }) => c.channel === 'seo'))
      .toMatchObject({
        touches: 2,
        attributedConversions: 1,
        attributedRevenueMinor: 10000,
      });
    expect(lastBody.channelBreakdown.find((c: { channel: string }) => c.channel === 'email'))
      .toMatchObject({
        touches: 2,
        attributedConversions: 1,
        attributedRevenueMinor: 101,
      });

    // Linear (10000 -> [3334, 3333, 3333]; 101 -> [34, 34, 33])
    const linearRes = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary?model=linear',
      headers: { authorization: `Bearer ${managerToken}`, 'x-workspace-id': harness.wsAId },
    });
    expect(linearRes.statusCode).toBe(200);
    const linearBody = linearRes.json();
    expect(linearBody.totalRevenueMinor).toBe(10101);
    expect(linearBody.paidPipelineMinor).toBe(3368);
    expect(linearBody.organicPipelineMinor).toBe(6733);
    expect(linearBody.paidPipelineMinor + linearBody.organicPipelineMinor).toBe(
      linearBody.totalRevenueMinor
    );
    const metaRow = linearBody.channelBreakdown.find((c: { channel: string }) => c.channel === 'meta_ads');
    const seoRow = linearBody.channelBreakdown.find((c: { channel: string }) => c.channel === 'seo');
    const emailRow = linearBody.channelBreakdown.find((c: { channel: string }) => c.channel === 'email');
    expect(metaRow.attributedRevenueMinor).toBe(3368);
    expect(seoRow.attributedRevenueMinor).toBe(3367);
    expect(emailRow.attributedRevenueMinor).toBe(3366);
    const summedChannelRevenue = linearBody.channelBreakdown.reduce(
      (sum: number, row: { attributedRevenueMinor: number }) => sum + row.attributedRevenueMinor,
      0
    );
    expect(summedChannelRevenue).toBe(10101);
  });

  it('aggregates ad spend + messaging spend, computes CPL/CAC/ROAS/ROI, and prevents cross-currency summation', async () => {
    const harness = setupHarness();
    const app = await buildTestApp(harness);
    const managerToken = await signAccessToken(
      { userId: harness.managerId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );
    const campId = new mongoose.Types.ObjectId().toHexString();
    const contactId = new mongoose.Types.ObjectId().toHexString();

    harness.attributionStore.seedAdCampaign({
      id: campId,
      workspaceId: harness.wsAId,
      platform: 'meta_ads',
      currency: 'GBP',
    });
    harness.attributionStore.seedAdMetric({
      workspaceId: harness.wsAId,
      adCampaignId: campId,
      platform: 'meta_ads',
      dateKey: '2027-01-12',
      currency: 'GBP',
      spendMinor: 2500,
      conversions: 2,
      revenueMinor: 10000,
    });
    // Cross-currency USD ad metric MUST NOT pollute GBP totalAdSpendMinor
    harness.attributionStore.seedAdMetric({
      workspaceId: harness.wsAId,
      adCampaignId: campId,
      platform: 'google_ads',
      dateKey: '2027-01-12',
      currency: 'USD',
      spendMinor: 88888,
      conversions: 1,
      revenueMinor: 99999,
    });

    // Messaging spend: 100 settled non-BYOK credits (GBP credit_pack_1000 = 2500p / 1000 = 2.5p/credit -> 250p)
    // BYOK & refunded entries must contribute 0
    harness.attributionStore.seedMessagingLedgerEntry({
      workspaceId: harness.wsAId,
      category: 'whatsapp_send',
      amount: 100,
      byokBypass: false,
      status: 'settled',
      createdAt: new Date('2027-01-12T10:00:00.000Z'),
    });
    harness.attributionStore.seedMessagingLedgerEntry({
      workspaceId: harness.wsAId,
      category: 'email_send',
      amount: 0,
      byokBypass: true,
      status: 'bypassed',
      createdAt: new Date('2027-01-12T10:05:00.000Z'),
    });
    harness.attributionStore.seedMessagingLedgerEntry({
      workspaceId: harness.wsAId,
      category: 'sms_send',
      amount: 50,
      byokBypass: false,
      status: 'refunded',
      createdAt: new Date('2027-01-12T10:10:00.000Z'),
    });

    await harness.attributionService.recordTouchpoint({
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      touchpointType: 'ad_click',
      channel: 'meta_ads',
      adCampaignId: campId,
      contactId,
      occurredAt: new Date('2027-01-12T09:00:00.000Z'),
    });

    await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      {
        idempotencyKey: 'gbp-conv-1',
        source: 'checkout_payment',
        eventName: 'Purchase',
        eventTimeUnix: Math.floor(new Date('2027-01-12T12:00:00.000Z').getTime() / 1000),
        valueMinor: 10000,
        currency: 'GBP',
        contactId,
      }
    );
    // Cross-currency USD conversion MUST NOT be summed into GBP totalRevenueMinor
    await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      {
        idempotencyKey: 'usd-conv-ignored',
        source: 'checkout_payment',
        eventName: 'Purchase',
        eventTimeUnix: Math.floor(new Date('2027-01-12T12:30:00.000Z').getTime() / 1000),
        valueMinor: 99999,
        currency: 'USD',
        contactId,
      }
    );

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary?model=linear&from=2027-01-12T00:00:00Z&to=2027-01-12T23:59:59Z',
      headers: { authorization: `Bearer ${managerToken}`, 'x-workspace-id': harness.wsAId },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      currency: 'GBP',
      totalAdSpendMinor: 2500,
      totalMessagingSpendMinor: 250,
      totalRevenueMinor: 10000,
      conversionsCount: 1,
      cplMinor: 2500,
      cacMinor: 2750,
      roas: 4,
      paidPipelineMinor: 10000,
      organicPipelineMinor: 0,
    });
    const metaChannel = body.channelBreakdown.find((c: { channel: string }) => c.channel === 'meta_ads');
    expect(metaChannel).toMatchObject({
      channel: 'meta_ads',
      touches: 1,
      attributedConversions: 1,
      attributedRevenueMinor: 10000,
      roi: 3, // (10000 - 2500) / 2500 = 3
    });
  });

  it('links ConversionsService UTMs/adCampaignId/shortLinkCode and FunnelsService submits/bookings without duplicate touchpoints', async () => {
    const harness = setupHarness();
    const campId = new mongoose.Types.ObjectId().toHexString();
    const contactId = new mongoose.Types.ObjectId().toHexString();

    // 1. Direct Conversion with UTMs + shortLinkCode -> creates linked touchpoint once (idempotent on replay)
    const conv1 = await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      {
        idempotencyKey: 'conv-utm-1',
        source: 'api',
        eventName: 'Purchase',
        valueMinor: 4000,
        currency: 'GBP',
        contactId,
        adCampaignId: campId,
        utmSource: 'google_ads',
        utmMedium: 'cpc',
        utmCampaign: 'spring_sale',
        shortLinkCode: 'go123',
      }
    );
    expect(conv1.deduped).toBe(false);

    const replay = await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      {
        idempotencyKey: 'conv-utm-1',
        source: 'api',
        eventName: 'Purchase',
        valueMinor: 4000,
        currency: 'GBP',
        contactId,
        adCampaignId: campId,
        utmSource: 'google_ads',
        utmMedium: 'cpc',
        utmCampaign: 'spring_sale',
        shortLinkCode: 'go123',
      }
    );
    expect(replay.deduped).toBe(true);

    // 2. Funnel submission -> records 1 ConversionEvent + 1 funnel_submit touchpoint (not 2!)
    const funnel = await harness.funnelsService.createFunnel({
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      rawInput: {
        name: 'Attr Funnel',
        slug: 'attr-funnel',
        blocks: [{ id: 'hero-1', type: 'hero', props: {} }],
        turnstileEnabled: false,
        gdprConsentRequired: true,
        status: 'PUBLISHED',
      },
    });
    const submitRes = await harness.funnelsService.submitPublicFunnel({
      slug: funnel.slug,
      rawInput: {
        email: 'lead@funnel.test',
        gdprConsent: true,
        adCampaignId: campId,
        utmSource: 'meta_ads',
        utmMedium: 'paid_social',
        utmCampaign: 'launch',
        valueMinor: 6000,
        currency: 'GBP',
      },
    });
    expect(submitRes.submitted).toBe(true);
    expect(submitRes.conversionEventId).toBeTruthy();

    // 3. Conversion WITHOUT UTMs/adCampaignId/shortLinkCode does NOT create a touchpoint
    await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      {
        idempotencyKey: 'conv-no-utm',
        source: 'api',
        eventName: 'Lead',
      }
    );

    // 4. Short-link click -> records short_link_click touchpoint
    const shortLink = await harness.funnelsService.createShortLink({
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      rawInput: {
        code: 'promo27',
        destinationUrl: 'https://example.com/offer',
        utmSource: 'newsletter',
        utmMedium: 'email',
        funnelId: funnel.id,
      },
    });
    await harness.funnelsService.resolveShortLinkRedirect(shortLink.code);

    const storedTouchpoints = await harness.attributionStore.listTouchpoints(harness.wsAId);
    expect(storedTouchpoints).toHaveLength(3);
    expect(storedTouchpoints.find((t) => t.conversionEventId === conv1.conversion.id)).toMatchObject({
      channel: 'google_ads',
      shortCode: 'go123',
      isPaid: true,
    });
    expect(
      storedTouchpoints.filter((t) => t.conversionEventId === submitRes.conversionEventId)
    ).toHaveLength(1);
    expect(storedTouchpoints.find((t) => t.touchpointType === 'short_link_click')).toMatchObject({
      channel: 'newsletter',
      shortCode: 'promo27',
      isPaid: false,
    });

    const summary = await harness.attributionService.getSummary(harness.wsAId, {
      model: 'linear',
    });
    expect(summary.totalRevenueMinor).toBe(10000);
    expect(summary.paidPipelineMinor).toBe(10000);
    expect(summary.conversionsCount).toBe(3);

    // Filtered by channel=google_ads
    const googleOnly = await harness.attributionService.getSummary(harness.wsAId, {
      model: 'linear',
      channel: 'google_ads',
    });
    expect(googleOnly.totalRevenueMinor).toBe(4000);
    expect(googleOnly.channelBreakdown).toHaveLength(1);
    expect(googleOnly.channelBreakdown[0].channel).toBe('google_ads');

    // Filtered by campaignId
    const campOnly = await harness.attributionService.getSummary(harness.wsAId, {
      model: 'linear',
      campaignId: campId,
    });
    expect(campOnly.totalRevenueMinor).toBe(10000);
  });

  it('wires AttributionService in server-phase3-wiring, app.ts, and composition-deps', async () => {
    const wiredAttr = createAttributionService();
    expect(wiredAttr).toBeInstanceOf(AttributionService);

    const wiredFunnel = createFunnelsService({
      rawEnv: {},
      integrationsService: createCompositionTestDeps().deps.integrationsService,
      recordAttributionTouchpoint: (tp) => wiredAttr.recordTouchpoint(tp),
    });
    expect(wiredFunnel).toBeInstanceOf(FunnelsService);

    const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
    expect(deps.attributionService).toBeInstanceOf(AttributionService);
    const app = await buildApiApp(deps);
    appsToClose.push(app);

    const unauth = await app.inject({ method: 'GET', url: '/api/v1/attribution/summary' });
    expect(unauth.statusCode).toBe(401);

    const token = await signAccessToken(
      { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      COMPOSITION_JWT_SECRET
    );
    const authed = await app.inject({
      method: 'GET',
      url: '/api/v1/attribution/summary',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
    });
    expect(authed.statusCode).toBe(200);
    expect(authed.json()).toMatchObject({
      currency: 'GBP',
      totalRevenueMinor: 0,
      conversionsCount: 0,
    });

    // Idempotent touchpoint creation via composition app (201 then 200)
    const firstTouch = await app.inject({
      method: 'POST',
      url: '/api/v1/attribution/touchpoints',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: {
        touchpointType: 'organic_search',
        channel: 'seo',
        idempotencyKey: 'tp-comp-1',
      },
    });
    expect(firstTouch.statusCode).toBe(201);
    expect(firstTouch.json().deduped).toBe(false);

    const replayTouch = await app.inject({
      method: 'POST',
      url: '/api/v1/attribution/touchpoints',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: {
        touchpointType: 'organic_search',
        channel: 'seo',
        idempotencyKey: 'tp-comp-1',
      },
    });
    expect(replayTouch.statusCode).toBe(200);
    expect(replayTouch.json().deduped).toBe(true);
  });

  it('recovers missed attribution touchpoints on ConversionsService idempotent retry', async () => {
    const harness = setupHarness();
    let failOnce = true;
    const flakyConversions = new ConversionsService({
      store: harness.conversionStore,
      integrationsService: createCompositionTestDeps().deps.integrationsService,
      getWorkspaceCurrency: async () => 'GBP',
      enqueueOutbox: async () => ({}),
      recordAttributionTouchpoint: async (tp) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('Transient attribution store failure');
        }
        return harness.attributionService.recordTouchpoint(tp);
      },
    });

    const payload = {
      idempotencyKey: 'retry-conv-1',
      source: 'api',
      eventName: 'Purchase',
      valueMinor: 5000,
      currency: 'GBP',
      utmSource: 'meta_ads',
      utmMedium: 'cpc',
    };

    await expect(
      flakyConversions.recordAndQueueConversion(
        { workspaceId: harness.wsAId, organizationId: harness.orgId },
        payload
      )
    ).rejects.toThrow('Transient attribution store failure');

    // Conversion was persisted, but touchpoint was missed on first attempt
    expect(await harness.attributionStore.listTouchpoints(harness.wsAId)).toHaveLength(0);

    // Retry with same idempotencyKey returns deduped: true AND recovers the missed touchpoint
    const retryRes = await flakyConversions.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      payload
    );
    expect(retryRes.deduped).toBe(true);

    const recovered = await harness.attributionStore.listTouchpoints(harness.wsAId);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({
      conversionEventId: retryRes.conversion.id,
      channel: 'meta_ads',
      isPaid: true,
    });
  });

  it('isolates repeat-converting contact journeys so conv2 does not inherit conv1 conversionEventId touchpoints', async () => {
    const harness = setupHarness();
    const contactId = new mongoose.Types.ObjectId().toHexString();

    // Shared pre-conversion touchpoint (no conversionEventId)
    await harness.attributionService.recordTouchpoint({
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      touchpointType: 'organic_search',
      channel: 'seo',
      contactId,
      occurredAt: new Date('2027-01-10T09:00:00.000Z'),
    });

    // Conv1 with its own conversion-terminal touchpoint (google_ads)
    const conv1 = await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      {
        idempotencyKey: 'repeat-conv-1',
        source: 'api',
        eventName: 'Purchase',
        eventTimeUnix: Math.floor(new Date('2027-01-10T10:00:00.000Z').getTime() / 1000),
        valueMinor: 2000,
        currency: 'GBP',
        contactId,
        utmSource: 'google_ads',
        utmMedium: 'cpc',
      }
    );

    // Conv2 later for the same contact with its own conversion-terminal touchpoint (email)
    const conv2 = await harness.conversionsService.recordAndQueueConversion(
      { workspaceId: harness.wsAId, organizationId: harness.orgId },
      {
        idempotencyKey: 'repeat-conv-2',
        source: 'api',
        eventName: 'Purchase',
        eventTimeUnix: Math.floor(new Date('2027-01-11T10:00:00.000Z').getTime() / 1000),
        valueMinor: 4000,
        currency: 'GBP',
        contactId,
        utmSource: 'email',
        utmMedium: 'newsletter',
      }
    );
    expect(conv1.conversion.id).not.toBe(conv2.conversion.id);

    // Linear:
    // - conv1 (2000) matches [seo, google_ads] -> 1000 each
    // - conv2 (4000) matches [seo, email] (MUST NOT include google_ads from conv1!) -> 2000 each
    const summary = await harness.attributionService.getSummary(harness.wsAId, {
      model: 'linear',
    });
    expect(summary.totalRevenueMinor).toBe(6000);
    const byChannel = Object.fromEntries(
      summary.channelBreakdown.map((row) => [row.channel, row])
    );
    expect(byChannel.seo.attributedRevenueMinor).toBe(3000);
    expect(byChannel.google_ads.attributedRevenueMinor).toBe(1000);
    expect(byChannel.email.attributedRevenueMinor).toBe(2000);
  });

  it('includes spend-only ad and messaging channels in channelBreakdown with 0 revenue and roi -1', async () => {
    const harness = setupHarness();
    const campId = new mongoose.Types.ObjectId().toHexString();

    harness.attributionStore.seedAdCampaign({
      id: campId,
      workspaceId: harness.wsAId,
      platform: 'linkedin_ads',
      currency: 'GBP',
    });
    harness.attributionStore.seedAdMetric({
      workspaceId: harness.wsAId,
      adCampaignId: campId,
      platform: 'linkedin_ads',
      dateKey: '2027-01-15',
      currency: 'GBP',
      spendMinor: 1500,
      conversions: 0,
      revenueMinor: 0,
    });
    harness.attributionStore.seedMessagingLedgerEntry({
      workspaceId: harness.wsAId,
      category: 'sms_send',
      amount: 100,
      byokBypass: false,
      status: 'settled',
      createdAt: new Date('2027-01-15T10:00:00.000Z'),
    });

    const summary = await harness.attributionService.getSummary(harness.wsAId, {
      model: 'linear',
    });
    expect(summary.totalAdSpendMinor).toBe(1500);
    expect(summary.totalMessagingSpendMinor).toBe(250);
    expect(summary.totalRevenueMinor).toBe(0);

    expect(summary.channelBreakdown).toEqual(
      expect.arrayContaining([
        {
          channel: 'linkedin_ads',
          touches: 0,
          attributedConversions: 0,
          attributedRevenueMinor: 0,
          roi: -1,
        },
        {
          channel: 'sms',
          touches: 0,
          attributedConversions: 0,
          attributedRevenueMinor: 0,
          roi: -1,
        },
      ])
    );
  });

  it('lets AttributionHelpers classify adCampaignId as paid_ads and shortCode as short_link on funnel submit and booking when utmSource is absent', async () => {
    const harness = setupHarness();
    const adCampaignId = new mongoose.Types.ObjectId().toHexString();

    const funnel = await harness.funnelsService.createFunnel({
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      rawInput: {
        name: 'Implant Ad Funnel',
        slug: 'implant-ad-funnel',
        blocks: [{ id: 'b1', type: 'hero', props: { headline: 'Implants' } }],
        status: 'PUBLISHED',
      },
    });

    await harness.funnelsService.submitPublicFunnel({
      slug: funnel.slug,
      rawInput: {
        email: 'adlead@example.com',
        gdprConsent: true,
        adCampaignId,
      },
    });

    await harness.funnelsService.submitPublicFunnel({
      slug: funnel.slug,
      rawInput: {
        email: 'shortlead@example.com',
        gdprConsent: true,
        shortCode: 'promo-spring',
      },
    });

    const bookService = new FunnelsService({
      store: new InMemoryFunnelsStore({ defaultWorkspaceCountry: 'GB' }),
      bookingClient: async () => ({
        provider: 'cal_com',
        externalBookingId: 'cal-book-99',
        status: 'CONFIRMED',
      }),
      recordAttributionTouchpoint: (tp) => harness.attributionService.recordTouchpoint(tp),
      recordConversionEvent: async () => undefined,
      now: () => new Date('2027-01-15T12:00:01.000Z'),
    });

    const bookFunnel = await bookService.createFunnel({
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      rawInput: {
        name: 'Booking Ad Funnel',
        slug: 'booking-ad-funnel',
        blocks: [{ id: 'b1', type: 'hero', props: { headline: 'Book' } }],
        status: 'PUBLISHED',
      },
    });

    await bookService.bookFunnelAppointment({
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      funnelId: bookFunnel.id,
      rawInput: {
        provider: 'cal_com',
        startTime: '2027-01-20T10:00:00.000Z',
        timezone: 'Europe/London',
        attendee: { name: 'Booking Lead', email: 'booklead@example.com' },
        gdprConsent: true,
        adCampaignId,
      },
    });

    const touches = await harness.attributionStore.listTouchpoints(harness.wsAId);
    const submitAdTouch = touches.find(
      (t) => t.touchpointType === 'funnel_submit' && t.adCampaignId === adCampaignId
    );
    const submitShortTouch = touches.find(
      (t) => t.touchpointType === 'funnel_submit' && t.shortCode === 'promo-spring'
    );
    const bookAdTouch = touches.find(
      (t) => t.touchpointType === 'funnel_booking' && t.adCampaignId === adCampaignId
    );

    expect(submitAdTouch?.channel).toBe('paid_ads');
    expect(submitAdTouch?.isPaid).toBe(true);
    expect(submitShortTouch?.channel).toBe('short_link');
    expect(bookAdTouch?.channel).toBe('paid_ads');
    expect(bookAdTouch?.isPaid).toBe(true);
  });
});
