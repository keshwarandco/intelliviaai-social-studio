import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../src/app.js';
import { CustomDomainModel } from '../src/models/custom-domain.model.js';
import { FunnelPageModel } from '../src/models/funnel-page.model.js';
import { ShortLinkModel } from '../src/models/short-link.model.js';
import {
  ConversionsService,
  InMemoryConversionEventStore,
} from '../src/modules/conversions/conversions.service.js';
import { createFunnelsService } from '../src/config/server-phase3-wiring.js';
import {
  createCompositeDomainProvider,
  createCalendarBookingClient,
} from '../src/modules/funnels/domains.providers.js';
import { InMemoryFunnelsStore } from '../src/modules/funnels/funnels.memory-store.js';
import {
  FunnelsService,
  type FunnelAttributionTouchpointInput,
} from '../src/modules/funnels/funnels.service.js';
import {
  IntegrationsService,
  buildIntegrationVaultAad,
  type IntegrationStore,
  type IntegrationRecord,
} from '../src/modules/integrations/integrations.service.js';
import { encryptSecrets } from '../src/modules/integrations/vault-crypto.js';
import { signAccessToken, type WorkspaceMembershipRecord } from '../src/plugins/auth-guard.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import {
  createCompositionTestDeps,
  TEST_JWT_SECRET,
  TEST_VAULT_KEY,
} from './helpers/composition-deps.js';

interface BuildFunnelsTestOptions {
  fetchImpl?: typeof fetch;
  cloudflareApiToken?: string;
  cloudflareZoneId?: string;
  vercelToken?: string;
  vercelProjectId?: string;
  turnstileSecretKey?: string;
  calComApiKey?: string;
  googleCalendarAccessToken?: string;
}

async function buildFunnelsTestApp(options: BuildFunnelsTestOptions = {}) {
  const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
  const orgBId = new mongoose.Types.ObjectId().toHexString();
  const workspaceBId = new mongoose.Types.ObjectId().toHexString();
  const creatorUserId = new mongoose.Types.ObjectId().toHexString();
  const analystUserId = new mongoose.Types.ObjectId().toHexString();
  const agentUserId = new mongoose.Types.ObjectId().toHexString();
  const orgBUserId = new mongoose.Types.ObjectId().toHexString();

  const memberships = new Map<string, WorkspaceMembershipRecord>([
    [
      `${userId}:${workspaceId}`,
      {
        organizationId: orgId,
        workspaceId,
        userId,
        role: 'ORG_OWNER',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
    [
      `${creatorUserId}:${workspaceId}`,
      {
        organizationId: orgId,
        workspaceId,
        userId: creatorUserId,
        role: 'CREATOR',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
    [
      `${analystUserId}:${workspaceId}`,
      {
        organizationId: orgId,
        workspaceId,
        userId: analystUserId,
        role: 'ANALYST_READONLY',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
    [
      `${agentUserId}:${workspaceId}`,
      {
        organizationId: orgId,
        workspaceId,
        userId: agentUserId,
        role: 'INBOX_AGENT',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
    [
      `${orgBUserId}:${workspaceBId}`,
      {
        organizationId: orgBId,
        workspaceId: workspaceBId,
        userId: orgBUserId,
        role: 'ORG_OWNER',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
  ]);

  const integrationRecords: IntegrationRecord[] = [];
  if (options.calComApiKey) {
    integrationRecords.push({
      id: new mongoose.Types.ObjectId().toHexString(),
      workspaceId,
      provider: 'cal_com',
      authMode: 'byo_app_credentials',
      isByok: true,
      status: 'active',
      encryptedSecrets: encryptSecrets(
        { apiKey: options.calComApiKey },
        TEST_VAULT_KEY,
        buildIntegrationVaultAad(1, workspaceId, 'cal_com'),
        1
      ),
      configuredSecretKeys: ['apiKey'],
      scopes: [],
      healthStatus: 'HEALTHY',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }
  if (options.googleCalendarAccessToken) {
    integrationRecords.push({
      id: new mongoose.Types.ObjectId().toHexString(),
      workspaceId,
      provider: 'google_calendar',
      authMode: 'oauth_managed',
      isByok: false,
      status: 'active',
      encryptedSecrets: encryptSecrets(
        { accessToken: options.googleCalendarAccessToken },
        TEST_VAULT_KEY,
        buildIntegrationVaultAad(1, workspaceId, 'google_calendar'),
        1
      ),
      configuredSecretKeys: ['accessToken'],
      scopes: [],
      healthStatus: 'HEALTHY',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  const integrationStore: IntegrationStore = {
    async listByWorkspace(wsId) {
      return integrationRecords.filter((r) => r.workspaceId === wsId);
    },
    async findById(wsId, id) {
      return integrationRecords.find((r) => r.workspaceId === wsId && r.id === id) ?? null;
    },
    async findByProvider(wsId, provider) {
      return integrationRecords.filter((r) => r.workspaceId === wsId && r.provider === provider);
    },
    async create() {
      throw new Error('Not needed');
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

  const conversionStore = new InMemoryConversionEventStore();
  const conversionsService = new ConversionsService({
    store: conversionStore,
    integrationsService,
    getWorkspaceCurrency: async () => 'GBP',
    enqueueOutbox: async () => ({}),
  });

  const touchpoints: FunnelAttributionTouchpointInput[] = [];
  const funnelsStore = new InMemoryFunnelsStore({
    defaultWorkspaceCountry: 'GB',
  });

  const fetchImpl = options.fetchImpl ?? vi.fn<typeof fetch>();
  const domainProvider = createCompositeDomainProvider({
    cloudflareApiToken: options.cloudflareApiToken,
    cloudflareZoneId: options.cloudflareZoneId,
    vercelToken: options.vercelToken,
    vercelProjectId: options.vercelProjectId,
    fetchImpl,
  });
  const bookingClient = createCalendarBookingClient({
    integrationsService,
    fetchImpl,
  });

  const funnelsService = new FunnelsService({
    store: funnelsStore,
    domainProvider,
    bookingClient,
    turnstileSecretKey: options.turnstileSecretKey,
    fetchImpl,
    recordConversionEvent: async (input) => {
      const res = await conversionsService.recordAndQueueConversion(
        { workspaceId: input.workspaceId, organizationId: input.organizationId },
        {
          idempotencyKey: input.idempotencyKey,
          source: input.source,
          eventName: input.eventName,
          valueMinor: input.valueMinor,
          currency: input.currency,
          contactId: input.contactId,
          adCampaignId: input.adCampaignId,
          email: input.email,
          phone: input.phone,
          firstName: input.firstName,
          lastName: input.lastName,
          country: input.country,
          fbp: input.fbp,
          fbc: input.fbc,
          gclid: input.gclid,
          eventSourceUrl: input.eventSourceUrl,
        }
      );
      return { conversionId: res.conversion.id };
    },
    recordAttributionTouchpoint: async (tp) => {
      touchpoints.push(tp);
    },
  });

  const app = await buildApiApp({
    ...deps,
    integrationsService,
    conversionsService,
    funnelsService,
    resolveMembership: async ({ userId: uId, workspaceId: wId }) =>
      memberships.get(`${uId}:${wId}`) ?? null,
  });

  const ownerToken = await signAccessToken(
    { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
    TEST_JWT_SECRET
  );
  const creatorToken = await signAccessToken(
    { userId: creatorUserId, organizationId: orgId, defaultWorkspaceId: workspaceId },
    TEST_JWT_SECRET
  );
  const analystToken = await signAccessToken(
    { userId: analystUserId, organizationId: orgId, defaultWorkspaceId: workspaceId },
    TEST_JWT_SECRET
  );
  const agentToken = await signAccessToken(
    { userId: agentUserId, organizationId: orgId, defaultWorkspaceId: workspaceId },
    TEST_JWT_SECRET
  );
  const orgBToken = await signAccessToken(
    { userId: orgBUserId, organizationId: orgBId, defaultWorkspaceId: workspaceBId },
    TEST_JWT_SECRET
  );

  return {
    app,
    orgId,
    workspaceId,
    orgBId,
    workspaceBId,
    ownerToken,
    creatorToken,
    analystToken,
    agentToken,
    orgBToken,
    funnelsStore,
    conversionStore,
    touchpoints,
    fetchImpl,
  };
}

describe('Phase 3 Block Funnels, Calendar Booking, Tracked Short Links & White-Label CNAMEs', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
  });

  it('enforces fail-closed tenantPlugin scoping on FunnelPageModel, ShortLinkModel, and CustomDomainModel', async () => {
    for (const Model of [FunnelPageModel, ShortLinkModel, CustomDomainModel]) {
      await expect(Model.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
      await expect(Model.findOne({ _id: new mongoose.Types.ObjectId() })).rejects.toBeInstanceOf(
        MissingTenantScopeError
      );
      await expect(Model.updateOne({}, { $set: { updatedAt: new Date() } })).rejects.toBeInstanceOf(
        MissingTenantScopeError
      );
      await expect(Model.deleteOne({})).rejects.toBeInstanceOf(MissingTenantScopeError);
      await expect(Model.aggregate([{ $limit: 1 }])).rejects.toBeInstanceOf(
        MissingTenantScopeError
      );
    }
  });

  it('rejects SSRF, IP literals, internal hosts, ports/paths, and intelliviaai.com spoofing on custom CNAMEs', async () => {
    const ctx = await buildFunnelsTestApp({
      cloudflareApiToken: 'cf-tok',
      cloudflareZoneId: 'cf-zone',
    });
    appsToClose.push(ctx.app);

    const badHosts = [
      '127.0.0.1',
      '169.254.169.254',
      '[::1]',
      'localhost',
      'service.local',
      'metadata.google.internal',
      'intelliviaai.com',
      'promo.intelliviaai.com',
      'portal.agency.com:8443',
      'portal.agency.com/admin',
      'user@portal.agency.com',
    ];

    for (const hostname of badHosts) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/domains',
        headers: {
          authorization: `Bearer ${ctx.ownerToken}`,
          'x-workspace-id': ctx.workspaceId,
        },
        payload: {
          hostname,
          purpose: 'funnel',
          provider: 'cloudflare_saas',
        },
      });
      expect(res.statusCode).toBe(400);

      const resolveRes = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/public/domain-resolve?host=${encodeURIComponent(hostname)}`,
      });
      expect(resolveRes.statusCode).toBe(400);
    }
  });

  it('provisions and verifies Cloudflare for SaaS and Vercel custom domains without simulated_success fakes', async () => {
    // 1. Fails closed with 503 when tokens are missing
    const unconfigured = await buildFunnelsTestApp({});
    appsToClose.push(unconfigured.app);

    const unconfRes = await unconfigured.app.inject({
      method: 'POST',
      url: '/api/v1/domains',
      headers: {
        authorization: `Bearer ${unconfigured.ownerToken}`,
        'x-workspace-id': unconfigured.workspaceId,
      },
      payload: {
        hostname: 'promo.clientbrand.com',
        purpose: 'funnel',
        provider: 'cloudflare_saas',
      },
    });
    expect(unconfRes.statusCode).toBe(503);

    // 2. Real Cloudflare + Vercel flow with mocked fetch
    let cfVerifyCount = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(init?.signal).toBeDefined();

      if (url.includes('api.cloudflare.com/client/v4/zones/zone-1/custom_hostnames') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id: 'cf_host_123',
              hostname: 'promo.clientbrand.com',
              status: 'pending',
              ssl: { status: 'pending_validation' },
              ownership_verification: {
                type: 'txt',
                name: '_cf-custom-hostname.promo.clientbrand.com',
                value: 'verify-token-abc',
              },
            },
          }),
          { status: 201 }
        );
      }

      if (url.includes('api.cloudflare.com/client/v4/zones/zone-1/custom_hostnames/cf_host_123')) {
        cfVerifyCount += 1;
        if (cfVerifyCount === 1) {
          return new Response(
            JSON.stringify({
              success: true,
              result: {
                id: 'cf_host_123',
                status: 'pending',
                ssl: { status: 'pending_validation' },
              },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id: 'cf_host_123',
              status: 'active',
              ssl: { status: 'active' },
            },
          }),
          { status: 200 }
        );
      }

      if (url.includes('api.vercel.com/v10/projects/proj-1/domains')) {
        return new Response(
          JSON.stringify({
            name: 'portal.agency.com',
            verified: false,
            verification: [
              { type: 'TXT', domain: '_vercel.portal.agency.com', value: 'vc-domain-verify=xyz' },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('api.vercel.com/v9/projects/proj-1/domains/portal.agency.com/verify')) {
        return new Response(JSON.stringify({ error: { message: 'DNS check failed' } }), {
          status: 500,
        });
      }

      return new Response('Not found', { status: 404 });
    });

    const ctx = await buildFunnelsTestApp({
      cloudflareApiToken: 'cf-secret',
      cloudflareZoneId: 'zone-1',
      vercelToken: 'vc-secret',
      vercelProjectId: 'proj-1',
      fetchImpl: fetchMock,
    });
    appsToClose.push(ctx.app);

    const funnelRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/funnels',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        name: 'Spring Offer',
        slug: 'spring-offer',
        status: 'PUBLISHED',
        blocks: [
          { id: 'hero-1', type: 'hero', props: { headline: 'Spring Offer' } },
          { id: 'form-1', type: 'lead_form', props: { fields: ['email'] } },
        ],
      },
    });
    expect(funnelRes.statusCode).toBe(201);
    const funnelId = funnelRes.json().funnel.id as string;

    const createCfRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/domains',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        hostname: 'promo.clientbrand.com',
        purpose: 'funnel',
        provider: 'cloudflare_saas',
        targetFunnelId: funnelId,
      },
    });
    expect(createCfRes.statusCode).toBe(201);
    const cfDomain = createCfRes.json().domain;
    expect(cfDomain.status).toBe('PENDING_DNS');
    expect(cfDomain.txtVerificationName).toBe('_cf-custom-hostname.promo.clientbrand.com');
    expect(cfDomain.txtVerificationValue).toBe('verify-token-abc');

    // Pending domain MUST NOT resolve publicly
    const pendingResolve = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/public/domain-resolve?host=promo.clientbrand.com',
    });
    expect(pendingResolve.statusCode).toBe(404);

    // First verify still pending
    const verify1 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/domains/${cfDomain.id}/verify`,
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(verify1.statusCode).toBe(200);
    expect(verify1.json().domain.status).toBe('PENDING_DNS');

    // Second verify active
    const verify2 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/domains/${cfDomain.id}/verify`,
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(verify2.statusCode).toBe(200);
    expect(verify2.json().domain.status).toBe('ACTIVE');

    // Now public domain-resolve succeeds
    const activeResolve = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/public/domain-resolve?host=promo.clientbrand.com',
    });
    expect(activeResolve.statusCode).toBe(200);
    expect(activeResolve.json()).toMatchObject({
      hostname: 'promo.clientbrand.com',
      purpose: 'funnel',
      workspaceId: ctx.workspaceId,
      targetFunnelId: funnelId,
      targetFunnelSlug: 'spring-offer',
      status: 'ACTIVE',
    });

    // Vercel provisioning + failed verification propagation
    const createVcRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/domains',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        hostname: 'portal.agency.com',
        purpose: 'portal',
        provider: 'vercel',
      },
    });
    expect(createVcRes.statusCode).toBe(201);
    const vcDomain = createVcRes.json().domain;
    expect(vcDomain.status).toBe('PENDING_DNS');
    expect(vcDomain.txtVerificationValue).toBe('vc-domain-verify=xyz');

    const failVerify = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/domains/${vcDomain.id}/verify`,
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(failVerify.statusCode).toBe(502);

    const domainsList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/domains',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(domainsList.statusCode).toBe(200);
    const updatedVc = domainsList.json().domains.find((d: { id: string }) => d.id === vcDomain.id);
    expect(updatedVc.status).toBe('FAILED');
    expect(updatedVc.lastError).toBeTruthy();
  });

  it('enforces Turnstile & GDPR consent on public funnel submission and records CAPI ConversionEvent + AttributionTouchpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        const bodyText = typeof init?.body === 'string' ? init.body : '';
        const success = bodyText.includes('good-turnstile-token');
        return new Response(JSON.stringify({ success }), { status: 200 });
      }
      return new Response('Unexpected', { status: 500 });
    });

    const ctx = await buildFunnelsTestApp({
      turnstileSecretKey: 'ts-secret-key',
      fetchImpl: fetchMock,
    });
    appsToClose.push(ctx.app);

    const draftRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/funnels',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        name: 'Draft Funnel',
        slug: 'draft-only',
        status: 'DRAFT',
        blocks: [{ id: 'b1', type: 'hero', props: {} }],
      },
    });
    expect(draftRes.statusCode).toBe(201);

    const draftPublicGet = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/public/funnels/draft-only',
    });
    expect(draftPublicGet.statusCode).toBe(404);

    const pubRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/funnels',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        name: 'Lead Capture Funnel',
        slug: 'summer-launch',
        status: 'PUBLISHED',
        metaPixelId: 'px_123',
        ga4MeasurementId: 'G-TEST123',
        turnstileEnabled: true,
        gdprConsentRequired: true,
        blocks: [
          { id: 'hero-1', type: 'hero', props: { title: 'Summer Launch' } },
          { id: 'form-1', type: 'lead_form', props: {} },
        ],
      },
    });
    expect(pubRes.statusCode).toBe(201);
    const funnelId = pubRes.json().funnel.id as string;

    const publicGet = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/public/funnels/summer-launch',
    });
    expect(publicGet.statusCode).toBe(200);
    expect(publicGet.json().funnel).toMatchObject({
      slug: 'summer-launch',
      metaPixelId: 'px_123',
      ga4MeasurementId: 'G-TEST123',
    });

    // Missing GDPR consent fails closed (400)
    const noConsent = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/public/funnels/summer-launch/submit',
      payload: {
        email: 'lead@example.com',
        gdprConsent: false,
        turnstileToken: 'good-turnstile-token',
      },
    });
    expect(noConsent.statusCode).toBe(400);

    // Missing Turnstile fails closed (400)
    const noTurnstile = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/public/funnels/summer-launch/submit',
      payload: {
        email: 'lead@example.com',
        gdprConsent: true,
      },
    });
    expect(noTurnstile.statusCode).toBe(400);

    // Invalid Turnstile fails closed (403)
    const badTurnstile = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/public/funnels/summer-launch/submit',
      payload: {
        email: 'lead@example.com',
        gdprConsent: true,
        turnstileToken: 'bad-token',
      },
    });
    expect(badTurnstile.statusCode).toBe(403);

    // Valid submission succeeds even if body attempts to spoof another workspaceId
    const adCampaignId = new mongoose.Types.ObjectId().toHexString();
    const okSubmit = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/public/funnels/summer-launch/submit',
      payload: {
        workspaceId: ctx.workspaceBId,
        email: 'Lead.User@Example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        country: 'GB',
        gdprConsent: true,
        turnstileToken: 'good-turnstile-token',
        utmSource: 'meta',
        utmMedium: 'paid_social',
        utmCampaign: 'summer_2027',
        adCampaignId,
        fbp: 'fb.1.1700000000.123456',
        fbc: 'fb.1.1700000000.abcdef',
        valueMinor: 5000,
        currency: 'GBP',
        eventSourceUrl: 'https://go.intelliviaai.com/summer-launch',
      },
    });
    expect(okSubmit.statusCode).toBe(201);
    const submitJson = okSubmit.json();
    expect(submitJson.submitted).toBe(true);
    expect(submitJson.funnelId).toBe(funnelId);
    expect(submitJson.conversionEventId).toBeTruthy();

    // Verify ConversionEvent created in workspace A (never spoofed workspace B) with hashed PII
    const conversions = await ctx.conversionStore.listByWorkspace(ctx.workspaceId, 10);
    expect(conversions).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      workspaceId: ctx.workspaceId,
      source: 'lead_form',
      eventName: 'Lead',
      valueMinor: 5000,
      currency: 'GBP',
      fbp: 'fb.1.1700000000.123456',
      fbc: 'fb.1.1700000000.abcdef',
    });
    expect(conversions[0]!.hashedUserData.em).toMatch(/^[a-f0-9]{64}$/);
    const conversionsB = await ctx.conversionStore.listByWorkspace(ctx.workspaceBId, 10);
    expect(conversionsB).toHaveLength(0);

    // Verify AttributionTouchpoint hook invoked
    expect(ctx.touchpoints).toHaveLength(1);
    expect(ctx.touchpoints[0]).toMatchObject({
      workspaceId: ctx.workspaceId,
      touchpointType: 'funnel_submit',
      funnelId,
      adCampaignId,
      utmSource: 'meta',
      utmMedium: 'paid_social',
      utmCampaign: 'summer_2027',
      conversionEventId: submitJson.conversionEventId,
      valueMinor: 5000,
      currency: 'GBP',
    });
  });

  it('handles Cal.com / Google Calendar bookings fail-closed when unconfigured and triggers conversion/attribution on real booking', async () => {
    const unconfCtx = await buildFunnelsTestApp({});
    appsToClose.push(unconfCtx.app);

    const fRes = await unconfCtx.app.inject({
      method: 'POST',
      url: '/api/v1/funnels',
      headers: {
        authorization: `Bearer ${unconfCtx.ownerToken}`,
        'x-workspace-id': unconfCtx.workspaceId,
      },
      payload: {
        name: 'Consult Funnel',
        slug: 'consult-call',
        status: 'PUBLISHED',
        blocks: [{ id: 'cal-1', type: 'booking_calendar', props: {} }],
      },
    });
    const unconfFunnelId = fRes.json().funnel.id as string;

    const failBook = await unconfCtx.app.inject({
      method: 'POST',
      url: `/api/v1/funnels/${unconfFunnelId}/book`,
      headers: {
        authorization: `Bearer ${unconfCtx.ownerToken}`,
        'x-workspace-id': unconfCtx.workspaceId,
      },
      payload: {
        provider: 'cal_com',
        startTime: '2027-02-01T10:00:00Z',
        eventTypeId: 42,
        attendee: { name: 'Grace Hopper', email: 'grace@example.com' },
        gdprConsent: true,
      },
    });
    expect(failBook.statusCode).toBe(503);

    // Configured Cal.com + Google Calendar
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(init?.signal).toBeDefined();
      if (url === 'https://api.cal.com/v2/bookings') {
        return new Response(
          JSON.stringify({
            status: 'success',
            data: { uid: 'cal_bk_999', id: 999, status: 'ACCEPTED' },
          }),
          { status: 201 }
        );
      }
      if (url.includes('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
        return new Response(
          JSON.stringify({
            id: 'gcal_evt_888',
            status: 'confirmed',
            htmlLink: 'https://calendar.google.com/event?eid=888',
          }),
          { status: 200 }
        );
      }
      return new Response('Unexpected', { status: 500 });
    });

    const ctx = await buildFunnelsTestApp({
      calComApiKey: 'cal_live_secret',
      googleCalendarAccessToken: 'gcal_oauth_tok',
      fetchImpl: fetchMock,
    });
    appsToClose.push(ctx.app);

    const pubRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/funnels',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        name: 'Booking Funnel',
        slug: 'book-demo',
        status: 'PUBLISHED',
        blocks: [{ id: 'cal-1', type: 'booking_calendar', props: {} }],
      },
    });
    const funnelId = pubRes.json().funnel.id as string;

    const calRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/funnels/${funnelId}/book`,
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        provider: 'cal_com',
        startTime: '2027-02-01T10:00:00Z',
        timezone: 'Europe/London',
        eventTypeId: 42,
        attendee: { name: 'Grace Hopper', email: 'grace@example.com', country: 'GB' },
        gdprConsent: true,
        utmSource: 'google',
        utmMedium: 'cpc',
        utmCampaign: 'demo_q1',
        valueMinor: 15000,
        currency: 'GBP',
      },
    });
    expect(calRes.statusCode).toBe(201);
    expect(calRes.json().booking).toMatchObject({
      provider: 'cal_com',
      externalBookingId: 'cal_bk_999',
    });
    expect(ctx.touchpoints).toHaveLength(1);
    expect(ctx.touchpoints[0]).toMatchObject({
      touchpointType: 'funnel_booking',
      funnelId,
      utmSource: 'google',
      valueMinor: 15000,
    });

    const gcalRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/funnels/${funnelId}/book`,
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        provider: 'google_calendar',
        startTime: '2027-02-02T14:00:00Z',
        endTime: '2027-02-02T14:30:00Z',
        attendee: { name: 'Alan Turing', email: 'alan@example.com' },
        gdprConsent: true,
      },
    });
    expect(gcalRes.statusCode).toBe(201);
    expect(gcalRes.json().booking).toMatchObject({
      provider: 'google_calendar',
      externalBookingId: 'gcal_evt_888',
    });
  });

  it('rejects unsafe redirect URLs on short links and safely tracks clicks + touchpoints', async () => {
    const ctx = await buildFunnelsTestApp({});
    appsToClose.push(ctx.app);

    const unsafeUrls = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'http://example.com/insecure',
      'https://127.0.0.1/internal',
      'https://localhost/admin',
      'https://metadata.google.internal/computeMetadata',
      'https://user:pass@example.com/leak',
    ];

    for (const destinationUrl of unsafeUrls) {
      const badRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/short-links',
        headers: {
          authorization: `Bearer ${ctx.ownerToken}`,
          'x-workspace-id': ctx.workspaceId,
        },
        payload: { destinationUrl },
      });
      expect(badRes.statusCode).toBe(400);
    }

    const adCampaignId = new mongoose.Types.ObjectId().toHexString();
    const okRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/short-links',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        code: 'spring27',
        destinationUrl: 'https://clientbrand.com/pricing',
        title: 'Spring Promo',
        utmSource: 'instagram',
        utmMedium: 'bio',
        utmCampaign: 'spring_launch',
        adCampaignId,
      },
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.json().shortLink.code).toBe('spring27');

    const clickRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/public/r/spring27',
    });
    expect(clickRes.statusCode).toBe(200);
    const clickJson = clickRes.json();
    expect(clickJson.clicksCount).toBe(1);
    expect(clickJson.redirectUrl).toContain('https://clientbrand.com/pricing');
    expect(clickJson.redirectUrl).toContain('utm_source=instagram');
    expect(clickJson.redirectUrl).toContain('utm_medium=bio');
    expect(clickJson.redirectUrl).toContain('utm_campaign=spring_launch');

    const redirectMode = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/public/r/spring27?redirect=true',
    });
    expect(redirectMode.statusCode).toBe(302);
    expect(redirectMode.headers.location).toContain('https://clientbrand.com/pricing');

    expect(ctx.touchpoints).toHaveLength(2);
    expect(ctx.touchpoints[0]).toMatchObject({
      workspaceId: ctx.workspaceId,
      touchpointType: 'short_link_click',
      shortCode: 'spring27',
      adCampaignId,
      utmSource: 'instagram',
    });
  });

  it('enforces funnels:read vs funnels:manage RBAC, fail-closed auth, and cross-tenant isolation', async () => {
    const ctx = await buildFunnelsTestApp({
      cloudflareApiToken: 'cf-secret',
      cloudflareZoneId: 'zone-1',
    });
    appsToClose.push(ctx.app);

    // Unauthenticated protected endpoints return 401
    for (const req of [
      { method: 'GET' as const, url: '/api/v1/funnels' },
      { method: 'POST' as const, url: '/api/v1/funnels' },
      { method: 'GET' as const, url: '/api/v1/short-links' },
      { method: 'POST' as const, url: '/api/v1/short-links' },
      { method: 'GET' as const, url: '/api/v1/domains' },
      { method: 'POST' as const, url: '/api/v1/domains' },
    ]) {
      const r = await ctx.app.inject(req);
      expect(r.statusCode).toBe(401);
    }

    // INBOX_AGENT denied funnels:read and funnels:manage
    expect(
      (
        await ctx.app.inject({
          method: 'GET',
          url: '/api/v1/funnels',
          headers: {
            authorization: `Bearer ${ctx.agentToken}`,
            'x-workspace-id': ctx.workspaceId,
          },
        })
      ).statusCode
    ).toBe(403);

    // CREATOR and ANALYST_READONLY allowed funnels:read, denied funnels:manage
    for (const token of [ctx.creatorToken, ctx.analystToken]) {
      const readRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/funnels',
        headers: {
          authorization: `Bearer ${token}`,
          'x-workspace-id': ctx.workspaceId,
        },
      });
      expect(readRes.statusCode).toBe(200);

      const writeRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/funnels',
        headers: {
          authorization: `Bearer ${token}`,
          'x-workspace-id': ctx.workspaceId,
        },
        payload: {
          name: 'Denied',
          slug: 'denied-slug',
          blocks: [{ id: 'h1', type: 'hero', props: {} }],
        },
      });
      expect(writeRes.statusCode).toBe(403);
    }

    // Cross-tenant isolation: workspace B cannot book or verify workspace A resources
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/funnels',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        name: 'Tenant A Funnel',
        slug: 'tenant-a-funnel',
        status: 'PUBLISHED',
        blocks: [{ id: 'h1', type: 'hero', props: {} }],
      },
    });
    const funnelAId = created.json().funnel.id as string;

    const crossBook = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/funnels/${funnelAId}/book`,
      headers: {
        authorization: `Bearer ${ctx.orgBToken}`,
        'x-workspace-id': ctx.workspaceBId,
      },
      payload: {
        provider: 'cal_com',
        startTime: '2027-02-01T10:00:00Z',
        attendee: { name: 'Spy', email: 'spy@example.com' },
        gdprConsent: true,
      },
    });
    expect(crossBook.statusCode).toBe(404);
  });

  it('wires createFunnelsService in server-phase3-wiring with Turnstile, CNAME providers, and optional attribution hook', async () => {
    const { deps, orgId, workspaceId } = createCompositionTestDeps();
    const touchpoints: FunnelAttributionTouchpointInput[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('custom_hostnames')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id: 'cf_wired_1',
              status: 'pending',
              ssl: { status: 'pending_validation' },
            },
          }),
          { status: 201 }
        );
      }
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const wiredService = createFunnelsService({
      rawEnv: {
        CLOUDFLARE_API_TOKEN: 'cf-wired-tok',
        CLOUDFLARE_ZONE_ID: 'cf-wired-zone',
        TURNSTILE_SECRET_KEY: 'ts-wired-secret',
      },
      integrationsService: deps.integrationsService,
      conversionsService: deps.conversionsService,
      recordAttributionTouchpoint: async (tp) => {
        touchpoints.push(tp);
      },
      fetchImpl: fetchMock,
    });

    expect(wiredService).toBeInstanceOf(FunnelsService);

    // Verify duplicate block ids are rejected with 400
    await expect(
      wiredService.createFunnel({
        workspaceId,
        organizationId: orgId,
        rawInput: {
          name: 'Dup Blocks',
          slug: 'dup-blocks',
          blocks: [
            { id: 'same', type: 'hero', props: {} },
            { id: 'same', type: 'cta', props: {} },
          ],
        },
      })
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('wraps fetch transport and timeout errors as 502/504 across domain verify, booking, and Turnstile without unhandled 500s', async () => {
    let mode: 'ok' | 'timeout' | 'network' = 'ok';
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (mode === 'timeout') {
        const err = new Error('The operation timed out');
        err.name = 'TimeoutError';
        throw err;
      }
      if (mode === 'network') {
        throw new TypeError('fetch failed: ECONNREFUSED');
      }
      if (url.includes('custom_hostnames')) {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              id: 'cf_net_1',
              status: 'pending',
              ssl: { status: 'pending_validation' },
            },
          }),
          { status: 201 }
        );
      }
      return new Response('Unexpected', { status: 404 });
    });

    const ctx = await buildFunnelsTestApp({
      cloudflareApiToken: 'cf-tok',
      cloudflareZoneId: 'cf-zone',
      turnstileSecretKey: 'ts-secret',
      calComApiKey: 'cal-key',
      fetchImpl: fetchMock,
    });
    appsToClose.push(ctx.app);

    const fRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/funnels',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        name: 'Transport Test Funnel',
        slug: 'transport-funnel',
        status: 'PUBLISHED',
        blocks: [{ id: 'b1', type: 'hero', props: {} }],
      },
    });
    const funnelId = fRes.json().funnel.id as string;

    const dRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/domains',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        hostname: 'transport.clientbrand.com',
        purpose: 'funnel',
        provider: 'cloudflare_saas',
      },
    });
    expect(dRes.statusCode).toBe(201);
    const domainId = dRes.json().domain.id as string;

    // 1. Timeout on verifyCustomDomain -> 504 + domain persisted as FAILED with lastError
    mode = 'timeout';
    const verifyTimeoutRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/domains/${domainId}/verify`,
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(verifyTimeoutRes.statusCode).toBe(504);

    const listAfterTimeout = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/domains',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(listAfterTimeout.json().domains[0]).toMatchObject({
      id: domainId,
      status: 'FAILED',
    });
    expect(listAfterTimeout.json().domains[0].lastError).toMatch(/timed out/i);

    // 2. Network failure on verifyCustomDomain -> 502 + domain persisted as FAILED
    mode = 'network';
    const verifyNetRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/domains/${domainId}/verify`,
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(verifyNetRes.statusCode).toBe(502);

    // 3. Timeout & network failure on Cal.com booking -> 504 / 502
    mode = 'timeout';
    const bookTimeoutRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/funnels/${funnelId}/book`,
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        provider: 'cal_com',
        startTime: '2027-02-01T10:00:00Z',
        eventTypeId: 42,
        attendee: { name: 'Ada', email: 'ada@example.com' },
        gdprConsent: true,
      },
    });
    expect(bookTimeoutRes.statusCode).toBe(504);

    mode = 'network';
    const bookNetRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/funnels/${funnelId}/book`,
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        provider: 'cal_com',
        startTime: '2027-02-01T10:00:00Z',
        eventTypeId: 42,
        attendee: { name: 'Ada', email: 'ada@example.com' },
        gdprConsent: true,
      },
    });
    expect(bookNetRes.statusCode).toBe(502);

    // 4. Timeout & network failure on Turnstile verification -> 504 / 502
    mode = 'timeout';
    const tsTimeoutRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/public/funnels/transport-funnel/submit',
      payload: {
        email: 'lead@example.com',
        gdprConsent: true,
        turnstileToken: 'tok-1',
      },
    });
    expect(tsTimeoutRes.statusCode).toBe(504);

    mode = 'network';
    const tsNetRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/public/funnels/transport-funnel/submit',
      payload: {
        email: 'lead@example.com',
        gdprConsent: true,
        turnstileToken: 'tok-1',
      },
    });
    expect(tsNetRes.statusCode).toBe(502);
  });

  it('rejects duplicate custom domain hostname with 409 DOMAIN_CONFLICT before invoking upstream provider', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          success: true,
          result: {
            id: 'cf_dup_1',
            status: 'pending',
            ssl: { status: 'pending_validation' },
          },
        }),
        { status: 201 }
      )
    );

    const ctx = await buildFunnelsTestApp({
      cloudflareApiToken: 'cf-tok',
      cloudflareZoneId: 'cf-zone',
      fetchImpl: fetchMock,
    });
    appsToClose.push(ctx.app);

    const first = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/domains',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        hostname: 'unique.clientbrand.com',
        purpose: 'funnel',
        provider: 'cloudflare_saas',
      },
    });
    expect(first.statusCode).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Same workspace duplicate -> 409 without calling Cloudflare again
    const dupSame = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/domains',
      headers: {
        authorization: `Bearer ${ctx.ownerToken}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        hostname: 'unique.clientbrand.com',
        purpose: 'funnel',
        provider: 'cloudflare_saas',
      },
    });
    expect(dupSame.statusCode).toBe(409);
    expect(dupSame.json().code).toBe('DOMAIN_CONFLICT');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Cross-tenant duplicate -> 409 without calling Cloudflare again
    const dupOther = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/domains',
      headers: {
        authorization: `Bearer ${ctx.orgBToken}`,
        'x-workspace-id': ctx.workspaceBId,
      },
      payload: {
        hostname: 'unique.clientbrand.com',
        purpose: 'funnel',
        provider: 'cloudflare_saas',
      },
    });
    expect(dupOther.statusCode).toBe(409);
    expect(dupOther.json().code).toBe('DOMAIN_CONFLICT');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
