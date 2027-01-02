import { createHmac } from 'node:crypto';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../src/app.js';
import { MobileDeviceTokenModel } from '../src/models/mobile-device-token.model.js';
import { INTERNAL_MOBILE_PUSH_PROVIDER } from '../src/models/workspace-integration.model.js';
import { CreateIntegrationSchema } from '../src/modules/integrations/integrations.service.js';
import { ExpoPushClient } from '../src/modules/mobile-push/mobile-push.client.js';
import { InMemoryMobilePushStore } from '../src/modules/mobile-push/mobile-push.memory-store.js';
import {
  MobilePushService,
  createStoreBackedHomeCommandReader,
} from '../src/modules/mobile-push/mobile-push.service.js';
import { InMemoryAdsStore } from '../src/modules/ads/ads.store.js';
import { InMemoryInboxStore, InboxService } from '../src/modules/inbox/inbox.service.js';
import { InMemorySocialPostStore } from '../src/modules/social/social-post.store.js';
import { signAccessToken } from '../src/plugins/auth-guard.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { createCompositionTestDeps, TEST_JWT_SECRET } from './helpers/composition-deps.js';

const FIXED_NOW = new Date('2027-01-02T12:00:00.000Z');
const META_WEBHOOK_SECRET = 'meta-webhook-secret-phase4-mobile-test';

function signMetaHub(rawBody: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

async function buildMobilePushHarness(options: {
  fetchImpl?: typeof fetch;
  now?: () => Date;
} = {}) {
  const socialPostStore = new InMemorySocialPostStore();
  const adsStore = new InMemoryAdsStore();
  const inboxStore = new InMemoryInboxStore();
  const mobilePushStore = new InMemoryMobilePushStore();

  const { deps, orgId, workspaceId: workspaceAId, userId: ownerAId } = createCompositionTestDeps();
  const workspaceBId = new mongoose.Types.ObjectId().toHexString();
  const agentAId = new mongoose.Types.ObjectId().toHexString();
  const creatorAId = new mongoose.Types.ObjectId().toHexString();
  const userBId = new mongoose.Types.ObjectId().toHexString();

  const expoClient = new ExpoPushClient({
    fetchImpl: options.fetchImpl ?? vi.fn<typeof fetch>(),
    expoAccessToken: 'expo-test-access-token',
  });

  const mobilePushService = new MobilePushService({
    store: mobilePushStore,
    client: expoClient,
    homeCommandReader: createStoreBackedHomeCommandReader({
      socialPostStore,
      inboxStore,
      adsStore,
    }),
    now: options.now ?? (() => FIXED_NOW),
  });

  const inboxService = new InboxService({
    store: inboxStore,
    messagingService: deps.messagingService,
    unifiedAIService: deps.unifiedAIService,
    brandKitService: deps.brandKitService,
    subjectService: deps.subjectService,
    metaWebhookSecret: META_WEBHOOK_SECRET,
    notifyTeamPush: (alert) => mobilePushService.notifyInboxTeamAlert(alert),
    now: options.now ?? (() => FIXED_NOW),
  });

  const memberships = new Map<string, { role: 'ORG_OWNER' | 'INBOX_AGENT' | 'CREATOR'; workspaceId: string }>([
    [`${workspaceAId}:${ownerAId}`, { role: 'ORG_OWNER', workspaceId: workspaceAId }],
    [`${workspaceAId}:${agentAId}`, { role: 'INBOX_AGENT', workspaceId: workspaceAId }],
    [`${workspaceAId}:${creatorAId}`, { role: 'CREATOR', workspaceId: workspaceAId }],
    [`${workspaceBId}:${userBId}`, { role: 'ORG_OWNER', workspaceId: workspaceBId }],
  ]);

  const app = await buildApiApp({
    ...deps,
    inboxService,
    mobilePushService,
    resolveMembership: async ({ userId, workspaceId }) => {
      const m = memberships.get(`${workspaceId}:${userId}`);
      if (!m) return null;
      return {
        organizationId: orgId,
        workspaceId,
        userId,
        role: m.role,
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      };
    },
  });

  const [ownerAToken, agentAToken, creatorAToken, userBToken] = await Promise.all([
    signAccessToken({ userId: ownerAId, organizationId: orgId, defaultWorkspaceId: workspaceAId }, TEST_JWT_SECRET),
    signAccessToken({ userId: agentAId, organizationId: orgId, defaultWorkspaceId: workspaceAId }, TEST_JWT_SECRET),
    signAccessToken({ userId: creatorAId, organizationId: orgId, defaultWorkspaceId: workspaceAId }, TEST_JWT_SECRET),
    signAccessToken({ userId: userBId, organizationId: orgId, defaultWorkspaceId: workspaceBId }, TEST_JWT_SECRET),
  ]);

  return {
    app,
    orgId,
    workspaceAId,
    workspaceBId,
    ownerAId,
    agentAId,
    creatorAId,
    userBId,
    tokens: {
      ownerA: ownerAToken,
      agentA: agentAToken,
      creatorA: creatorAToken,
      userB: userBToken,
    },
    socialPostStore,
    adsStore,
    inboxStore,
    mobilePushStore,
    mobilePushService,
  };
}

describe('Phase 4 Mobile Expo Push, Device Token Registry & Home Command API', () => {
  const cleanupApps: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanupApps.length > 0) {
      await cleanupApps.pop()?.();
    }
  });

  it('attaches fail-closed tenantPlugin on MobileDeviceTokenModel and forbids expo_push in WorkspaceIntegration', async () => {
    const wsPath = MobileDeviceTokenModel.schema.path('workspaceId');
    expect(wsPath).toBeDefined();
    expect(wsPath.options.required).toBe(true);
    expect(wsPath.options.index).toBe(true);
    expect(wsPath.options.immutable).toBe(true);

    const uniqueTokenIndex = MobileDeviceTokenModel.schema
      .indexes()
      .find(([spec, opts]) => spec.expoPushToken === 1 && opts?.unique === true);
    expect(uniqueTokenIndex).toBeDefined();

    await expect(MobileDeviceTokenModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(MobileDeviceTokenModel.findOne({ expoPushToken: 'ExponentPushToken[abc]' })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(MobileDeviceTokenModel.countDocuments({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(MobileDeviceTokenModel.updateOne({}, { status: 'REVOKED' })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(MobileDeviceTokenModel.deleteOne({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(MobileDeviceTokenModel.estimatedDocumentCount()).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(MobileDeviceTokenModel.aggregate([{ $group: { _id: '$status' } }])).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );

    const badIntegration = CreateIntegrationSchema.safeParse({
      provider: INTERNAL_MOBILE_PUSH_PROVIDER,
      authMode: 'platform_managed',
    });
    expect(badIntegration.success).toBe(false);
    if (!badIntegration.success) {
      expect(badIntegration.error.issues[0]?.message).toMatch(/web_push/i);
    }
  });

  it('validates Expo tokens, binds auth.userId + workspaceId, prevents cross-user/cross-workspace hijacking, and enforces ownership on DELETE', async () => {
    const ctx = await buildMobilePushHarness();
    cleanupApps.push(() => ctx.app.close());

    // Invalid tokens (FCM URL, empty, whitespace, CRLF) -> 400
    for (const badToken of [
      '',
      'https://fcm.googleapis.com/fcm/send/abc',
      'ExponentPushToken[has space]',
      'ExponentPushToken[abc]\r\n',
    ]) {
      const badRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mobile/devices/register',
        headers: {
          authorization: `Bearer ${ctx.tokens.agentA}`,
          'x-workspace-id': ctx.workspaceAId,
        },
        payload: { expoPushToken: badToken, platform: 'ios' },
      });
      expect(badRes.statusCode).toBe(400);
    }

    // Valid registration binds auth.userId + workspaceId
    const regRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/devices/register',
      headers: {
        authorization: `Bearer ${ctx.tokens.agentA}`,
        'x-workspace-id': ctx.workspaceAId,
      },
      payload: {
        expoPushToken: 'ExponentPushToken[agent-a-phone-001]',
        platform: 'ios',
        deviceName: 'Agent iPhone 16',
        appVersion: '1.0.0',
        alertCategories: ['inbox_message', 'inbox_sla'],
      },
    });
    expect(regRes.statusCode).toBe(201);
    const registered = regRes.json().device;
    expect(registered.workspaceId).toBe(ctx.workspaceAId);
    expect(registered.userId).toBe(ctx.agentAId);
    expect(registered.status).toBe('ACTIVE');

    // Same (workspaceId, userId, expoPushToken) updates idempotently
    const updateRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/devices/register',
      headers: {
        authorization: `Bearer ${ctx.tokens.agentA}`,
        'x-workspace-id': ctx.workspaceAId,
      },
      payload: {
        expoPushToken: 'ExponentPushToken[agent-a-phone-001]',
        platform: 'ios',
        deviceName: 'Agent iPhone 16 Pro',
        appVersion: '1.0.1',
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json().device.id).toBe(registered.id);
    expect(updateRes.json().device.deviceName).toBe('Agent iPhone 16 Pro');

    // Different user in same workspace cannot hijack token -> 409 MOBILE_TOKEN_CONFLICT
    const sameWsHijack = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/devices/register',
      headers: {
        authorization: `Bearer ${ctx.tokens.creatorA}`,
        'x-workspace-id': ctx.workspaceAId,
      },
      payload: {
        expoPushToken: 'ExponentPushToken[agent-a-phone-001]',
        platform: 'ios',
      },
    });
    expect(sameWsHijack.statusCode).toBe(409);
    expect(sameWsHijack.json().code).toBe('MOBILE_TOKEN_CONFLICT');

    // Different workspace cannot hijack token -> 409 MOBILE_TOKEN_CONFLICT
    const crossWsHijack = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/devices/register',
      headers: {
        authorization: `Bearer ${ctx.tokens.userB}`,
        'x-workspace-id': ctx.workspaceBId,
      },
      payload: {
        expoPushToken: 'ExponentPushToken[agent-a-phone-001]',
        platform: 'ios',
      },
    });
    expect(crossWsHijack.statusCode).toBe(409);
    expect(crossWsHijack.json().code).toBe('MOBILE_TOKEN_CONFLICT');

    // Non-manager user (CREATOR) cannot delete Agent A's device -> 403
    const forbiddenDel = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/mobile/devices/${registered.id}`,
      headers: {
        authorization: `Bearer ${ctx.tokens.creatorA}`,
        'x-workspace-id': ctx.workspaceAId,
      },
    });
    expect(forbiddenDel.statusCode).toBe(403);

    // Cross-workspace DELETE returns 404
    const crossWsDel = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/mobile/devices/${registered.id}`,
      headers: {
        authorization: `Bearer ${ctx.tokens.userB}`,
        'x-workspace-id': ctx.workspaceBId,
      },
    });
    expect(crossWsDel.statusCode).toBe(404);

    // Owner (workspace:manage) can revoke Agent A's device
    const ownerDelRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/mobile/devices/${registered.id}`,
      headers: {
        authorization: `Bearer ${ctx.tokens.ownerA}`,
        'x-workspace-id': ctx.workspaceAId,
      },
    });
    expect(ownerDelRes.statusCode).toBe(200);
    expect(ownerDelRes.json().device.status).toBe('REVOKED');

    // Agent A can reactivate their own revoked device idempotently
    const reactivateRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/devices/register',
      headers: {
        authorization: `Bearer ${ctx.tokens.agentA}`,
        'x-workspace-id': ctx.workspaceAId,
      },
      payload: {
        expoPushToken: 'ExponentPushToken[agent-a-phone-001]',
        platform: 'ios',
      },
    });
    expect(reactivateRes.statusCode).toBe(200);
    expect(reactivateRes.json().device.status).toBe('ACTIVE');

    // Agent A can revoke own device
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/mobile/devices/${registered.id}`,
      headers: {
        authorization: `Bearer ${ctx.tokens.agentA}`,
        'x-workspace-id': ctx.workspaceAId,
      },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().device.status).toBe('REVOKED');
  });

  it('marks DeviceNotRegistered tickets immediately and wraps Expo gateway errors/timeouts as 502/504', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              { status: 'ok', id: 'expo-ticket-1' },
              {
                status: 'error',
                message: '"ExponentPushToken[stale-device]" is not a registered push notification recipient',
                details: { error: 'DeviceNotRegistered' },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ status: 'ok', id: 'expo-ticket-2' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ errors: [{ code: 'INTERNAL_SERVER_ERROR' }] }), { status: 503 })
      )
      .mockRejectedValueOnce(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));

    const ctx = await buildMobilePushHarness({ fetchImpl: fetchMock });
    cleanupApps.push(() => ctx.app.close());

    const reg1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/devices/register',
      headers: { authorization: `Bearer ${ctx.tokens.ownerA}`, 'x-workspace-id': ctx.workspaceAId },
      payload: { expoPushToken: 'ExponentPushToken[healthy-device]', platform: 'ios' },
    });
    const reg2 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/devices/register',
      headers: { authorization: `Bearer ${ctx.tokens.agentA}`, 'x-workspace-id': ctx.workspaceAId },
      payload: { expoPushToken: 'ExponentPushToken[stale-device]', platform: 'android' },
    });
    expect(reg1.statusCode).toBe(201);
    expect(reg2.statusCode).toBe(201);

    // Non-manager cannot dispatch workspace-wide alerts -> 403
    const forbiddenDispatch = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/alerts/dispatch',
      headers: { authorization: `Bearer ${ctx.tokens.agentA}`, 'x-workspace-id': ctx.workspaceAId },
      payload: { category: 'inbox_sla', title: 'SLA Alert', body: 'Thread overdue' },
    });
    expect(forbiddenDispatch.statusCode).toBe(403);

    // Dispatch succeeds for healthy device and marks stale device DEVICE_NOT_REGISTERED
    const dispatchRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/alerts/dispatch',
      headers: { authorization: `Bearer ${ctx.tokens.ownerA}`, 'x-workspace-id': ctx.workspaceAId },
      payload: {
        category: 'inbox_sla',
        title: 'SLA Breach',
        body: '2 conversations exceeded 15m SLA',
        deepLinkPath: '/inbox',
      },
    });
    expect(dispatchRes.statusCode).toBe(200);
    expect(dispatchRes.json()).toMatchObject({
      attemptedCount: 2,
      deliveredCount: 1,
      deviceNotRegisteredCount: 1,
      failedCount: 0,
    });

    const staleRecord = await ctx.mobilePushStore.findById(ctx.workspaceAId, reg2.json().device.id);
    expect(staleRecord?.status).toBe('DEVICE_NOT_REGISTERED');
    expect(staleRecord?.lastError).toMatch(/not a registered/i);

    // Subsequent dispatch skips the DEVICE_NOT_REGISTERED token and only targets healthy-device
    const secondDispatchRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/alerts/dispatch',
      headers: { authorization: `Bearer ${ctx.tokens.ownerA}`, 'x-workspace-id': ctx.workspaceAId },
      payload: {
        category: 'inbox_sla',
        title: 'SLA Reminder',
        body: '1 active device expected',
      },
    });
    expect(secondDispatchRes.statusCode).toBe(200);
    expect(secondDispatchRes.json()).toMatchObject({
      attemptedCount: 1,
      deliveredCount: 1,
      deviceNotRegisteredCount: 0,
    });

    // Verify Expo endpoint, auth header, and AbortSignal timeout were used
    expect(fetchMock).toHaveBeenCalledWith(
      'https://exp.host/--/api/v2/push/send',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer expo-test-access-token',
          'content-type': 'application/json',
        }),
        signal: expect.any(AbortSignal),
      })
    );

    // Upstream 503 wraps cleanly as 502
    const badGatewayRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/alerts/dispatch',
      headers: { authorization: `Bearer ${ctx.tokens.ownerA}`, 'x-workspace-id': ctx.workspaceAId },
      payload: { category: 'inbox_sla', title: 'SLA Breach', body: 'Retry test' },
    });
    expect(badGatewayRes.statusCode).toBe(502);

    // Upstream timeout wraps cleanly as 504
    const timeoutRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/alerts/dispatch',
      headers: { authorization: `Bearer ${ctx.tokens.ownerA}`, 'x-workspace-id': ctx.workspaceAId },
      payload: { category: 'inbox_sla', title: 'SLA Breach', body: 'Timeout test' },
    });
    expect(timeoutRes.statusCode).toBe(504);
  });

  it('aggregates workspace-scoped Home Command metrics without cross-tenant leakage', async () => {
    const ctx = await buildMobilePushHarness();
    cleanupApps.push(() => ctx.app.close());

    // Workspace A: 2 PENDING_APPROVAL posts, 1 DRAFT
    await ctx.socialPostStore.create({
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
      caption: 'Pending A1',
      hashtags: [],
      mediaUrls: [],
      aspectRatio: '1:1',
      isAiGenerated: false,
      targets: [{ provider: 'meta_ig', integrationId: 'int-1', status: 'PENDING' }],
      state: 'PENDING_APPROVAL',
      reconciliationRequired: false,
    });
    await ctx.socialPostStore.create({
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
      caption: 'Pending A2',
      hashtags: [],
      mediaUrls: [],
      aspectRatio: '1:1',
      isAiGenerated: false,
      targets: [{ provider: 'linkedin', integrationId: 'int-2', status: 'PENDING' }],
      state: 'PENDING_APPROVAL',
      reconciliationRequired: false,
    });
    await ctx.socialPostStore.create({
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
      caption: 'Draft A3',
      hashtags: [],
      mediaUrls: [],
      aspectRatio: '1:1',
      isAiGenerated: false,
      targets: [{ provider: 'linkedin', integrationId: 'int-2', status: 'PENDING' }],
      state: 'DRAFT',
      reconciliationRequired: false,
    });

    // Workspace A: 1 SLA breached OPEN thread + 1 within-SLA OPEN thread
    await ctx.inboxStore.createThread({
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
      channel: 'whatsapp',
      externalThreadKey: 'wa:breached-a',
      status: 'OPEN',
      lastDirection: 'inbound',
      slaDueAt: new Date(FIXED_NOW.getTime() - 60_000),
      slaBreached: false,
      unreadCount: 1,
    });
    await ctx.inboxStore.createThread({
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
      channel: 'email',
      externalThreadKey: 'email:ok-a',
      status: 'OPEN',
      lastDirection: 'inbound',
      slaDueAt: new Date(FIXED_NOW.getTime() + 600_000),
      slaBreached: false,
      unreadCount: 1,
    });

    // Workspace A: 1 ACTIVE campaign with spend/revenue + 1 AUTO_PAUSED_CPA campaign
    await ctx.adsStore.create({
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
      platform: 'meta_ads',
      name: 'UK Spring Launch',
      objective: 'SALES_CONVERSIONS',
      currency: 'GBP',
      dailyBudgetMinor: 10000,
      targetCountries: ['GB'],
      targeting: { interests: [], keywords: [] },
      creative: {},
      status: 'ACTIVE',
      latestMetrics: {
        spendMinor: 5000,
        impressions: 12000,
        clicks: 420,
        conversions: 15,
        revenueMinor: 22500,
        cpcMinor: 12,
        cpmMinor: 416,
        ctrPercent: 3.5,
        cplMinor: 333,
        roas: 4.5,
      },
    });
    const dailyFallbackCampaign = await ctx.adsStore.create({
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
      platform: 'linkedin_ads',
      name: 'UK B2B Retargeting',
      objective: 'LEAD_GENERATION',
      currency: 'GBP',
      dailyBudgetMinor: 4000,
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
    });
    await ctx.adsStore.upsertDailyMetrics({
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
      adCampaignId: dailyFallbackCampaign.id,
      platform: 'linkedin_ads',
      externalCampaignId: 'li-camp-1',
      dateKey: '2027-01-02',
      currency: 'GBP',
      spendMinor: 2500,
      impressions: 2000,
      clicks: 40,
      conversions: 2,
      revenueMinor: 7500,
      cpcMinor: 62,
      cpmMinor: 1250,
      ctrPercent: 2,
      cplMinor: 1250,
      roas: 3,
    });
    await ctx.adsStore.create({
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
      platform: 'google_ads',
      name: 'CPA Guardrailed',
      objective: 'LEAD_GENERATION',
      currency: 'GBP',
      dailyBudgetMinor: 5000,
      targetCountries: ['GB'],
      targeting: { interests: [], keywords: [] },
      creative: {},
      status: 'AUTO_PAUSED_CPA',
      latestMetrics: {
        spendMinor: 3000,
        impressions: 4000,
        clicks: 90,
        conversions: 1,
        revenueMinor: 0,
        cpcMinor: 33,
        cpmMinor: 750,
        ctrPercent: 2.25,
        cplMinor: 3000,
        roas: 0,
      },
    });

    // Workspace B: separate records that must NEVER leak into Workspace A
    await ctx.socialPostStore.create({
      workspaceId: ctx.workspaceBId,
      organizationId: ctx.orgId,
      caption: 'Pending B1',
      hashtags: [],
      mediaUrls: [],
      aspectRatio: '1:1',
      isAiGenerated: false,
      targets: [{ provider: 'meta_ig', integrationId: 'int-b', status: 'PENDING' }],
      state: 'PENDING_APPROVAL',
      reconciliationRequired: false,
    });
    await ctx.inboxStore.createThread({
      workspaceId: ctx.workspaceBId,
      organizationId: ctx.orgId,
      channel: 'ig_dm',
      externalThreadKey: 'ig:breached-b',
      status: 'OPEN',
      lastDirection: 'inbound',
      slaBreached: true,
      unreadCount: 2,
    });

    const homeA = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/mobile/home-command',
      headers: {
        authorization: `Bearer ${ctx.tokens.creatorA}`,
        'x-workspace-id': ctx.workspaceAId,
      },
    });
    expect(homeA.statusCode).toBe(200);
    expect(homeA.json()).toMatchObject({
      workspaceId: ctx.workspaceAId,
      pendingApprovalsCount: 2,
      inboxSlaBreachedCount: 1,
      inboxOpenCount: 2,
      paidAdsSummary: {
        activeCampaignCount: 2,
        autoPausedCpaCount: 1,
        activeDailyBudgetMinor: 14000,
        totalSpendMinor: 7500,
        totalRevenueMinor: 30000,
        blendedRoas: 4,
      },
      dailyAiBriefing: {
        available: true,
        priority: 'urgent',
      },
    });

    const homeB = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/mobile/home-command',
      headers: {
        authorization: `Bearer ${ctx.tokens.userB}`,
        'x-workspace-id': ctx.workspaceBId,
      },
    });
    expect(homeB.statusCode).toBe(200);
    expect(homeB.json()).toMatchObject({
      workspaceId: ctx.workspaceBId,
      pendingApprovalsCount: 1,
      inboxSlaBreachedCount: 1,
      paidAdsSummary: {
        activeCampaignCount: 0,
        totalSpendMinor: 0,
      },
    });
  });

  it('delivers expo_push alerts from InboxService webhook ingestion and reports failed status honestly when Expo fails', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ status: 'ok', id: 'inbox-push-1' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )
      .mockRejectedValueOnce(new Error('Expo DNS resolution failed'));

    const ctx = await buildMobilePushHarness({ fetchImpl: fetchMock });
    cleanupApps.push(() => ctx.app.close());

    ctx.inboxStore.seedIntegrationAccount({
      channel: 'ig_dm',
      accountExternalId: 'ig-biz-ws-a',
      workspaceId: ctx.workspaceAId,
      organizationId: ctx.orgId,
    });

    // Register subscribed agent in Workspace A and another agent in Workspace B
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/devices/register',
      headers: { authorization: `Bearer ${ctx.tokens.agentA}`, 'x-workspace-id': ctx.workspaceAId },
      payload: {
        expoPushToken: 'ExponentPushToken[ws-a-inbox-agent]',
        platform: 'ios',
        alertCategories: ['inbox_message'],
      },
    });
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mobile/devices/register',
      headers: { authorization: `Bearer ${ctx.tokens.userB}`, 'x-workspace-id': ctx.workspaceBId },
      payload: {
        expoPushToken: 'ExponentPushToken[ws-b-isolated-user]',
        platform: 'android',
        alertCategories: ['inbox_message'],
      },
    });

    const rawBody1 = JSON.stringify({
      channel: 'ig_dm',
      accountExternalId: 'ig-biz-ws-a',
      externalThreadKey: 'ig-user-99',
      senderName: 'Maya',
      body: 'Is this available in London?',
      externalMessageId: 'ig-msg-1',
    });

    const webhookOk = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/social',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signMetaHub(rawBody1, META_WEBHOOK_SECRET),
      },
      payload: rawBody1,
    });
    expect(webhookOk.statusCode).toBe(200);
    expect(webhookOk.json().pushAlertStatus).toBe('sent');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const sentPayload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Array<{
      to: string;
      data?: Record<string, string>;
    }>;
    expect(sentPayload).toHaveLength(1);
    expect(sentPayload[0]?.to).toBe('ExponentPushToken[ws-a-inbox-agent]');
    expect(sentPayload[0]?.data?.deepLinkPath).toMatch(/^\/inbox\//);

    // Second inbound message when Expo gateway fails -> webhook succeeds but reports pushAlertStatus: 'failed'
    const rawBody2 = JSON.stringify({
      channel: 'ig_dm',
      accountExternalId: 'ig-biz-ws-a',
      externalThreadKey: 'ig-user-99',
      senderName: 'Maya',
      body: 'Following up urgently!',
      externalMessageId: 'ig-msg-2',
    });
    const webhookFailedPush = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/social',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signMetaHub(rawBody2, META_WEBHOOK_SECRET),
      },
      payload: rawBody2,
    });
    expect(webhookFailedPush.statusCode).toBe(200);
    expect(webhookFailedPush.json().pushAlertStatus).toBe('failed');
  });
});
