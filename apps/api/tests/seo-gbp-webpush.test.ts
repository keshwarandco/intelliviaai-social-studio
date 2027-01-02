import { generateKeyPairSync } from 'node:crypto';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../src/app.js';
import { GbpReviewModel } from '../src/models/gbp-review.model.js';
import { SeoArticleModel } from '../src/models/seo-article.model.js';
import { WebPushSubscriptionModel } from '../src/models/web-push-subscription.model.js';
import {
  IntegrationsService,
  buildIntegrationVaultAad,
  type IntegrationStore,
  type StoredWorkspaceIntegration,
} from '../src/modules/integrations/integrations.service.js';
import { encryptSecrets } from '../src/modules/integrations/vault-crypto.js';
import { InMemoryMessagingStore } from '../src/modules/messaging/messaging.store.js';
import { MessagingService } from '../src/modules/messaging/messaging.service.js';
import { InMemorySeoStore } from '../src/modules/seo/seo.memory-store.js';
import { buildSeoJsonLd } from '../src/modules/seo/seo.publishers.js';
import { SeoService, createContactLinkToken } from '../src/modules/seo/seo.service.js';
import { signAccessToken, type WorkspaceMembershipRecord } from '../src/plugins/auth-guard.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import {
  createCompositionTestDeps,
  TEST_JWT_SECRET,
  TEST_VAULT_KEY,
} from './helpers/composition-deps.js';

function createVapidSecretPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pubJwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const privJwk = privateKey.export({ format: 'jwk' }) as { d: string };
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(pubJwk.x, 'base64url'),
    Buffer.from(pubJwk.y, 'base64url'),
  ]);
  return {
    publicKey: rawPub.toString('base64url'),
    privateKey: privJwk.d,
  };
}

function makeIntegrationRecord(
  workspaceId: string,
  provider: StoredWorkspaceIntegration['provider'],
  secrets: Record<string, string>
): StoredWorkspaceIntegration {
  const now = new Date();
  return {
    id: new mongoose.Types.ObjectId().toHexString(),
    workspaceId,
    provider,
    authMode: 'byo_app_credentials',
    isByok: true,
    status: 'active',
    encryptedSecrets: encryptSecrets(
      secrets,
      TEST_VAULT_KEY,
      buildIntegrationVaultAad(1, workspaceId, provider),
      1
    ),
    configuredSecretKeys: Object.keys(secrets).sort(),
    scopes: [],
    healthStatus: 'HEALTHY',
    createdAt: now,
    updatedAt: now,
  };
}

async function buildSeoTestHarness(options: {
  fetchImpl?: typeof fetch;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  integrations?: StoredWorkspaceIntegration[];
} = {}) {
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

  const records = [...(options.integrations ?? [])];
  const integrationStore: IntegrationStore = {
    async listByWorkspace(wsId, opts) {
      return records.filter(
        (r) => r.workspaceId === wsId && (!opts?.provider || r.provider === opts.provider)
      );
    },
    async findById(wsId, id) {
      return records.find((r) => r.workspaceId === wsId && r.id === id) ?? null;
    },
    async findByProvider(wsId, provider, opts) {
      return records.filter(
        (r) =>
          r.workspaceId === wsId &&
          r.provider === provider &&
          (!opts?.status || r.status === opts.status)
      );
    },
    async create() {
      throw new Error('Unused');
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

  const seoStore = new InMemorySeoStore();
  seoStore.seedWorkspace({
    id: workspaceId,
    organizationId: orgId,
    name: 'Glow Clinic UK',
    slug: 'glow-clinic-uk',
    country: 'GB',
    status: 'active',
  });
  seoStore.seedWorkspace({
    id: workspaceBId,
    organizationId: orgBId,
    name: 'Other Studio',
    slug: 'other-studio',
    country: 'GB',
    status: 'active',
  });

  const messagingStore = new InMemoryMessagingStore();
  messagingStore.seedWorkspaceConfig(workspaceId, { country: 'GB' });
  const outboxEvents: Array<Record<string, unknown>> = [];
  const creditLedger = {
    async reserveCredits() {
      return { idempotentReplay: false, balanceAfter: 499 };
    },
    async refundReservation() {},
  };
  const messagingService = new MessagingService({
    store: messagingStore,
    creditLedger: creditLedger as never,
    integrationsService,
    enqueueOutbox: async (ev) => {
      outboxEvents.push(ev as unknown as Record<string, unknown>);
      return ev;
    },
  });

  const unifiedAIService = {
    generatePostVariations: vi.fn().mockResolvedValue({
      workspaceId,
      organizationId: orgId,
      channel: 'gbp_review',
      locale: 'en-GB',
      provider: 'openai',
      model: 'gpt-4o-mini',
      isByok: true,
      isAiGenerated: true,
      costCredits: 0,
      idempotencyKey: 'ai-1',
      claimAudit: { passed: true, flaggedClaims: [] },
      variations: [
        {
          headline: 'SEO Brief',
          body: 'Thank you so much for your 5-star review! We are delighted you loved your visit.',
          cta: 'Book again',
          hashtags: [],
          outputWithDisclaimer:
            'Thank you so much for your 5-star review! We are delighted you loved your visit. (AI-generated draft)',
          isAiGenerated: true,
          claimAudit: { passed: true, flaggedClaims: [] },
        },
      ],
      attempts: [{ provider: 'openai', ok: true }],
    }),
  };

  const seoService = new SeoService({
    store: seoStore,
    integrationsService,
    unifiedAIService,
    brandKitService: deps.brandKitService,
    subjectService: deps.subjectService,
    fetchImpl: options.fetchImpl,
    dnsLookup: options.dnsLookup ?? (async () => [{ address: '93.184.216.34', family: 4 }]),
    webBaseUrl: 'https://app.intelliviaai.com',
    contactLinkSecret: TEST_JWT_SECRET,
  });

  const app = await buildApiApp({
    ...deps,
    integrationsService,
    messagingService,
    seoService,
    resolveMembership: async ({ userId: uId, workspaceId: wId }) =>
      memberships.get(`${uId}:${wId}`) ?? null,
  });

  const signFor = (uId: string, oId = orgId, wId = workspaceId) =>
    signAccessToken(
      { userId: uId, organizationId: oId, defaultWorkspaceId: wId },
      TEST_JWT_SECRET
    );

  return {
    app,
    seoStore,
    messagingStore,
    outboxEvents,
    unifiedAIService,
    orgId,
    workspaceId,
    orgBId,
    workspaceBId,
    ownerToken: await signFor(userId),
    creatorToken: await signFor(creatorUserId),
    analystToken: await signFor(analystUserId),
    agentToken: await signFor(agentUserId),
    orgBToken: await signFor(orgBUserId, orgBId, workspaceBId),
  };
}

describe('Task 5: AI SEO Blog CMS, GBP Review Desk & Public Web Push', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
    vi.restoreAllMocks();
  });

  it('fails closed via tenantPlugin on SeoArticleModel, GbpReviewModel, and WebPushSubscriptionModel', async () => {
    for (const Model of [SeoArticleModel, GbpReviewModel, WebPushSubscriptionModel]) {
      await expect(Model.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
      await expect(Model.findOne({ _id: new mongoose.Types.ObjectId() })).rejects.toBeInstanceOf(
        MissingTenantScopeError
      );
      await expect(Model.aggregate([{ $match: { status: 'ACTIVE' } }])).rejects.toBeInstanceOf(
        MissingTenantScopeError
      );
    }
  });

  it('builds deterministic JSON-LD schemas for Article, FAQPage, HowTo, and Product', () => {
    const faqJsonLd = buildSeoJsonLd({
      schemaType: 'FAQPage',
      title: 'Laser Facial FAQ',
      slug: 'laser-facial-faq',
      targetKeyword: 'laser facial london',
      secondaryKeywords: ['skin rejuvenation'],
      contentMarkdown: '## How long does it take?\nAbout 45 minutes.\n\n## Is there downtime?\nMinimal redness for 24 hours.',
      workspaceSlug: 'glow-clinic-uk',
      workspaceName: 'Glow Clinic UK',
      baseUrl: 'https://app.intelliviaai.com',
      publishedAt: new Date('2027-01-02T00:00:00.000Z'),
    });

    expect(faqJsonLd['@context']).toBe('https://schema.org');
    expect(faqJsonLd['@type']).toBe('FAQPage');
    expect(faqJsonLd.url).toBe('https://app.intelliviaai.com/blog/glow-clinic-uk/laser-facial-faq');
    expect(faqJsonLd.mainEntity).toEqual([
      {
        '@type': 'Question',
        name: 'How long does it take?',
        acceptedAnswer: { '@type': 'Answer', text: 'About 45 minutes.' },
      },
      {
        '@type': 'Question',
        name: 'Is there downtime?',
        acceptedAnswer: { '@type': 'Answer', text: 'Minimal redness for 24 hours.' },
      },
    ]);

    const howTo = buildSeoJsonLd({
      schemaType: 'HowTo',
      title: 'Pre-Visit Prep',
      slug: 'pre-visit-prep',
      targetKeyword: 'facial prep',
      secondaryKeywords: [],
      contentMarkdown: '1. Cleanse face gently\n2. Avoid direct sun for 48 hours',
      workspaceSlug: 'glow-clinic-uk',
      workspaceName: 'Glow Clinic UK',
      baseUrl: 'https://app.intelliviaai.com',
    });
    expect(howTo['@type']).toBe('HowTo');
    expect((howTo.step as Array<{ position: number }>).length).toBe(2);
  });

  it('enforces RBAC, publishes multi-target CMS articles with SSRF + 502/504 guards, and serves public blog strictly by slug', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const s = String(url);
      if (s.includes('wp-json/wp/v2/posts')) {
        return new Response(JSON.stringify({ id: 401, link: 'https://blog.glow.example/seo-guide' }), {
          status: 201,
        });
      }
      if (s.includes('api.webflow.com')) {
        return new Response(JSON.stringify({ id: 'wf-item-99' }), { status: 202 });
      }
      if (s.includes('myshopify.com')) {
        return new Response(JSON.stringify({ article: { id: 888 } }), { status: 201 });
      }
      if (s.includes('hooks.glow.example')) {
        return new Response(JSON.stringify({ received: true }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    const wsId = new mongoose.Types.ObjectId().toHexString();
    const h = await buildSeoTestHarness({ fetchImpl: fetchMock });
    appsToClose.push(h.app);

    // Re-seed integrations against the harness's actual workspaceId
    const h2 = await buildSeoTestHarness({
      fetchImpl: fetchMock,
      integrations: [],
    });
    appsToClose.push(h2.app);
    expect(wsId).toHaveLength(24);

    // RBAC checks
    const unauth = await h.app.inject({ method: 'GET', url: '/api/v1/seo/articles' });
    expect(unauth.statusCode).toBe(401);

    const agentRead = await h.app.inject({
      method: 'GET',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${h.agentToken}`, 'x-workspace-id': h.workspaceId },
    });
    expect(agentRead.statusCode).toBe(403);

    const creatorWrite = await h.app.inject({
      method: 'POST',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${h.creatorToken}`, 'x-workspace-id': h.workspaceId },
      payload: {
        title: 'Creator Draft',
        slug: 'creator-draft',
        targetKeyword: 'aesthetic',
        contentMarkdown: '# Draft',
      },
    });
    expect(creatorWrite.statusCode).toBe(403);

    // SSRF guard rejects private/loopback webhookUrl
    const ssrfRes = await h.app.inject({
      method: 'POST',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${h.ownerToken}`, 'x-workspace-id': h.workspaceId },
      payload: {
        title: 'SSRF Probe',
        slug: 'ssrf-probe',
        targetKeyword: 'ssrf',
        contentMarkdown: '# Probe',
        publishTargets: ['webhook'],
        webhookUrl: 'https://127.0.0.1/steal',
        status: 'PUBLISHED',
      },
    });
    expect(ssrfRes.statusCode).toBe(400);

    // Draft article is not exposed on public blog endpoint
    const draftRes = await h.app.inject({
      method: 'POST',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${h.ownerToken}`, 'x-workspace-id': h.workspaceId },
      payload: {
        title: 'Draft Guide',
        slug: 'draft-guide',
        targetKeyword: 'hydrafacial',
        contentMarkdown: '# Draft Guide',
        status: 'DRAFT',
      },
    });
    expect(draftRes.statusCode).toBe(201);

    const publicDraft = await h.app.inject({
      method: 'GET',
      url: '/api/v1/public/blog/glow-clinic-uk/draft-guide',
    });
    expect(publicDraft.statusCode).toBe(404);

    // Published article with webhook target
    const pubRes = await h.app.inject({
      method: 'POST',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${h.ownerToken}`, 'x-workspace-id': h.workspaceId },
      payload: {
        title: 'HydraFacial Complete Guide',
        slug: 'hydrafacial-complete-guide',
        targetKeyword: 'hydrafacial london',
        secondaryKeywords: ['glow facial'],
        contentMarkdown: '# HydraFacial\n\nComplete clinic guide.',
        publishTargets: ['intellivia_blog', 'webhook'],
        webhookUrl: 'https://hooks.glow.example/cms',
        schemaType: 'BlogPosting',
        generateAiBrief: true,
        status: 'PUBLISHED',
      },
    });
    expect(pubRes.statusCode).toBe(201);
    const created = pubRes.json().article;
    expect(created.isAiGenerated).toBe(true);
    expect(created.jsonLd['@type']).toBe('BlogPosting');
    expect(created.targetResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 'intellivia_blog', status: 'PUBLISHED' }),
        expect.objectContaining({ target: 'webhook', status: 'PUBLISHED' }),
      ])
    );

    // Public blog resolves strictly by workspaceSlug + articleSlug
    const publicOk = await h.app.inject({
      method: 'GET',
      url: '/api/v1/public/blog/glow-clinic-uk/hydrafacial-complete-guide',
    });
    expect(publicOk.statusCode).toBe(200);
    expect(publicOk.json().article.slug).toBe('hydrafacial-complete-guide');
    expect(publicOk.json().workspace.slug).toBe('glow-clinic-uk');

    // Cross-tenant isolation: Workspace B cannot see Workspace A articles
    const orgBList = await h.app.inject({
      method: 'GET',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${h.orgBToken}`, 'x-workspace-id': h.workspaceBId },
    });
    expect(orgBList.statusCode).toBe(200);
    expect(orgBList.json().articles).toEqual([]);

    // Upstream CMS 502 wrapping
    const failingFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('Bad Gateway', { status: 500 })
    );
    const hFail = await buildSeoTestHarness({ fetchImpl: failingFetch });
    appsToClose.push(hFail.app);
    const failPub = await hFail.app.inject({
      method: 'POST',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${hFail.ownerToken}`, 'x-workspace-id': hFail.workspaceId },
      payload: {
        title: 'Broken Webhook',
        slug: 'broken-webhook',
        targetKeyword: 'broken',
        contentMarkdown: '# Broken',
        publishTargets: ['webhook'],
        webhookUrl: 'https://hooks.glow.example/fail',
        status: 'PUBLISHED',
      },
    });
    expect(failPub.statusCode).toBe(502);
  });

  it('publishes to WordPress, Webflow, and Shopify Blog when real workspace integrations exist', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const s = String(url);
      if (s === 'https://wp.glow.example/wp-json/wp/v2/posts') {
        return new Response(JSON.stringify({ id: 77, link: 'https://wp.glow.example/seo' }), {
          status: 201,
        });
      }
      if (s === 'https://api.webflow.com/v2/collections/col-1/items') {
        return new Response(JSON.stringify({ id: 'wf-1' }), { status: 202 });
      }
      if (s === 'https://glow.myshopify.com/admin/api/2024-10/blogs/blog-1/articles.json') {
        return new Response(JSON.stringify({ article: { id: 901 } }), { status: 201 });
      }
      return new Response('unexpected', { status: 500 });
    });

    // Build with dynamic workspaceId by inspecting first, or seeding via integration store
    const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
    const integrations = [
      makeIntegrationRecord(workspaceId, 'wordpress', {
        siteUrl: 'https://wp.glow.example',
        username: 'admin',
        applicationPassword: 'wp-app-password',
      }),
      makeIntegrationRecord(workspaceId, 'webflow', {
        accessToken: 'wf-token',
        collectionId: 'col-1',
      }),
      makeIntegrationRecord(workspaceId, 'shopify', {
        shopDomain: 'glow.myshopify.com',
        accessToken: 'shpat-123',
        blogId: 'blog-1',
      }),
    ];
    const integrationsService = new IntegrationsService({
      vaultMasterKey: TEST_VAULT_KEY,
      store: {
        async listByWorkspace(wsId) {
          return integrations.filter((i) => i.workspaceId === wsId);
        },
        async findById(wsId, id) {
          return integrations.find((i) => i.workspaceId === wsId && i.id === id) ?? null;
        },
        async findByProvider(wsId, provider) {
          return integrations.filter((i) => i.workspaceId === wsId && i.provider === provider);
        },
        async create() {
          throw new Error('unused');
        },
        async updateHealth() {
          return null;
        },
        async deleteById() {
          return false;
        },
      },
    });
    const seoStore = new InMemorySeoStore();
    seoStore.seedWorkspace({
      id: workspaceId,
      organizationId: orgId,
      name: 'Glow Clinic UK',
      slug: 'glow-clinic-uk',
      country: 'GB',
      status: 'active',
    });
    const seoService = new SeoService({
      store: seoStore,
      integrationsService,
      unifiedAIService: { generatePostVariations: vi.fn() } as never,
      brandKitService: deps.brandKitService,
      subjectService: deps.subjectService,
      fetchImpl: fetchMock,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    const app = await buildApiApp({ ...deps, integrationsService, seoService });
    appsToClose.push(app);
    const token = await signAccessToken(
      { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    );

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: {
        title: 'Multi Target SEO',
        slug: 'multi-target-seo',
        targetKeyword: 'multi target',
        contentMarkdown: '# Multi Target',
        publishTargets: ['wordpress', 'webflow', 'shopify_blog'],
        status: 'PUBLISHED',
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().article.targetResults).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Duplicate slug fails 409 BEFORE calling external CMS fetchImpl
    const callsBeforeDup = fetchMock.mock.calls.length;
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: {
        title: 'Multi Target SEO Duplicate',
        slug: 'multi-target-seo',
        targetKeyword: 'multi target',
        contentMarkdown: '# Dup',
        publishTargets: ['wordpress', 'webflow'],
        status: 'PUBLISHED',
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(fetchMock.mock.calls.length).toBe(callsBeforeDup);

    // Partial multi-target failure: Target 1 (wordpress) succeeds, Target 2 (webflow) fails 500 -> returns 502 AND persists both targetResults
    const partialFetch = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const s = String(url);
      if (s === 'https://wp.glow.example/wp-json/wp/v2/posts') {
        return new Response(JSON.stringify({ id: 707, link: 'https://wp.glow.example/partial' }), {
          status: 201,
        });
      }
      return new Response('Webflow down', { status: 500 });
    });
    const partialSeoService = new SeoService({
      store: seoStore,
      integrationsService,
      unifiedAIService: { generatePostVariations: vi.fn() } as never,
      brandKitService: deps.brandKitService,
      subjectService: deps.subjectService,
      fetchImpl: partialFetch,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      contactLinkSecret: TEST_JWT_SECRET,
    });
    const partialApp = await buildApiApp({ ...deps, integrationsService, seoService: partialSeoService });
    appsToClose.push(partialApp);

    const partialRes = await partialApp.inject({
      method: 'POST',
      url: '/api/v1/seo/articles',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: {
        title: 'Partial Publish SEO',
        slug: 'partial-publish-seo',
        targetKeyword: 'partial seo',
        contentMarkdown: '# Partial',
        publishTargets: ['wordpress', 'webflow'],
        status: 'PUBLISHED',
      },
    });
    expect(partialRes.statusCode).toBe(502);
    const persistedPartial = seoStore.articles.find((a) => a.slug === 'partial-publish-seo');
    expect(persistedPartial).toBeDefined();
    expect(persistedPartial?.targetResults).toEqual([
      expect.objectContaining({ target: 'wordpress', status: 'PUBLISHED', externalId: '707' }),
      expect.objectContaining({ target: 'webflow', status: 'FAILED' }),
    ]);
  });

  it('enforces human-in-the-loop GBP review sync, ai-draft, and fail-closed approve-reply', async () => {
    const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
    const gbpCreds: StoredWorkspaceIntegration[] = [];

    const integrationsService = new IntegrationsService({
      vaultMasterKey: TEST_VAULT_KEY,
      store: {
        async listByWorkspace(wsId) {
          return gbpCreds.filter((i) => i.workspaceId === wsId);
        },
        async findById(wsId, id) {
          return gbpCreds.find((i) => i.workspaceId === wsId && i.id === id) ?? null;
        },
        async findByProvider(wsId, provider) {
          return gbpCreds.filter((i) => i.workspaceId === wsId && i.provider === provider);
        },
        async create() {
          throw new Error('unused');
        },
        async updateHealth() {
          return null;
        },
        async deleteById() {
          return false;
        },
      },
    });

    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      const s = String(url);
      if (s.endsWith('/reviews') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            reviews: [
              {
                reviewId: 'rev-1',
                reviewer: { displayName: 'Amelia' },
                starRating: 'FIVE',
                comment: 'Amazing results!',
                createTime: '2027-01-01T10:00:00.000Z',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (s.endsWith('/reviews/rev-1/reply') && init?.method === 'PUT') {
        return new Response(JSON.stringify({ comment: 'Thank you Amelia!' }), { status: 200 });
      }
      return new Response('upstream error', { status: 500 });
    });

    const seoStore = new InMemorySeoStore();
    seoStore.seedWorkspace({
      id: workspaceId,
      organizationId: orgId,
      name: 'Glow Clinic UK',
      slug: 'glow-clinic-uk',
      country: 'GB',
      status: 'active',
    });
    const aiMock = vi.fn().mockResolvedValue({
      workspaceId,
      organizationId: orgId,
      channel: 'gbp_review',
      locale: 'en-GB',
      provider: 'openai',
      model: 'gpt-4o-mini',
      isByok: true,
      isAiGenerated: true,
      costCredits: 0,
      idempotencyKey: 'ai-gbp-1',
      claimAudit: { passed: true, flaggedClaims: [] },
      variations: [
        {
          headline: 'Reply',
          body: 'Thank you Amelia for visiting Glow Clinic UK!',
          cta: '',
          hashtags: [],
          outputWithDisclaimer: 'Thank you Amelia for visiting Glow Clinic UK!',
          isAiGenerated: true,
          claimAudit: { passed: true, flaggedClaims: [] },
        },
      ],
      attempts: [{ provider: 'openai', ok: true }],
    });

    const seoService = new SeoService({
      store: seoStore,
      integrationsService,
      unifiedAIService: { generatePostVariations: aiMock },
      brandKitService: deps.brandKitService,
      subjectService: deps.subjectService,
      fetchImpl: fetchMock,
    });

    const app = await buildApiApp({ ...deps, integrationsService, seoService });
    appsToClose.push(app);
    const token = await signAccessToken(
      { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    );

    // Fails closed without GBP credentials on sync
    const syncNoCreds = await app.inject({
      method: 'POST',
      url: '/api/v1/seo/gbp-reviews/sync',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
    });
    expect(syncNoCreds.statusCode).toBe(503);

    // Add GBP credentials and sync
    gbpCreds.push(
      makeIntegrationRecord(workspaceId, 'google_business', {
        accessToken: 'gbp-access-tok',
        locationName: 'accounts/123/locations/456',
      })
    );

    const syncOk = await app.inject({
      method: 'POST',
      url: '/api/v1/seo/gbp-reviews/sync',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
    });
    expect(syncOk.statusCode).toBe(200);
    expect(syncOk.json().syncedCount).toBe(1);
    const reviewId = syncOk.json().reviews[0].id as string;

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/seo/gbp-reviews',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().reviews).toHaveLength(1);

    // AI draft marks isAiGenerated: true and does NOT call PUT /reply
    const draftRes = await app.inject({
      method: 'POST',
      url: `/api/v1/seo/gbp-reviews/${reviewId}/ai-draft`,
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: { toneHint: 'warm and grateful' },
    });
    expect(draftRes.statusCode).toBe(200);
    expect(draftRes.json().isAiGenerated).toBe(true);
    expect(draftRes.json().review.status).toBe('DRAFTED');
    expect(fetchMock).toHaveBeenCalledTimes(1); // Only the GET sync so far

    // Fails closed if approved: false
    const unapproved = await app.inject({
      method: 'POST',
      url: `/api/v1/seo/gbp-reviews/${reviewId}/approve-reply`,
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: { replyText: 'Thank you Amelia!', approved: false, isAiGenerated: true },
    });
    expect(unapproved.statusCode).toBe(400);

    // Fails closed if GBP credentials are removed before approve-reply
    const savedCred = gbpCreds.pop()!;
    const missingCredsApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/seo/gbp-reviews/${reviewId}/approve-reply`,
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: { replyText: 'Thank you Amelia!', approved: true, isAiGenerated: true },
    });
    expect(missingCredsApprove.statusCode).toBe(503);

    // Restore credentials and approve -> dispatches real PUT reply
    gbpCreds.push(savedCred);
    const approveOk = await app.inject({
      method: 'POST',
      url: `/api/v1/seo/gbp-reviews/${reviewId}/approve-reply`,
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: {
        replyText: 'Thank you Amelia for visiting Glow Clinic UK!',
        approved: true,
        isAiGenerated: true,
      },
    });
    expect(approveOk.statusCode).toBe(200);
    expect(approveOk.json().review.status).toBe('REPLIED');
    expect(approveOk.json().review.replyApproved).toBe(true);
    expect(approveOk.json().review.replyIsAiGenerated).toBe(true);
  });

  it('subscribes public web_push strictly by slug/funnel and dispatches outbound channel: web_push via MessagingService', async () => {
    const vapid = createVapidSecretPair();
    const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();

    const vapidIntegration = makeIntegrationRecord(workspaceId, 'web_push', {
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      subject: 'mailto:push@glow.example',
    });

    const integrationsService = new IntegrationsService({
      vaultMasterKey: TEST_VAULT_KEY,
      store: {
        async listByWorkspace(wsId) {
          return wsId === workspaceId ? [vapidIntegration] : [];
        },
        async findById(wsId, id) {
          return wsId === workspaceId && vapidIntegration.id === id ? vapidIntegration : null;
        },
        async findByProvider(wsId, provider) {
          return wsId === workspaceId && provider === 'web_push' ? [vapidIntegration] : [];
        },
        async create() {
          throw new Error('unused');
        },
        async updateHealth() {
          return null;
        },
        async deleteById() {
          return false;
        },
      },
    });

    const seoStore = new InMemorySeoStore();
    seoStore.seedWorkspace({
      id: workspaceId,
      organizationId: orgId,
      name: 'Glow Clinic UK',
      slug: 'glow-clinic-uk',
      country: 'GB',
      status: 'active',
    });
    const messagingStore = new InMemoryMessagingStore();
    messagingStore.seedWorkspaceConfig(workspaceId, { country: 'GB' });
    const contactId = new mongoose.Types.ObjectId().toHexString();
    messagingStore.seedContact(workspaceId, {
      id: contactId,
      country: 'GB',
      timezone: 'Europe/London',
      webPushOptIn: true,
      suppressedChannels: [],
      isErased: false,
    });
    seoStore.seedContact(workspaceId, contactId);

    const outboxEvents: Array<Record<string, unknown>> = [];
    const messagingService = new MessagingService({
      store: messagingStore,
      creditLedger: {
        async reserveCredits() {
          return { idempotentReplay: false, balanceAfter: 499 };
        },
        async refundReservation() {},
      } as never,
      integrationsService,
      now: () => new Date('2027-01-02T14:00:00.000Z'),
      enqueueOutbox: async (ev) => {
        outboxEvents.push(ev as unknown as Record<string, unknown>);
        return ev;
      },
    });

    const seoService = new SeoService({
      store: seoStore,
      integrationsService,
      unifiedAIService: { generatePostVariations: vi.fn() } as never,
      brandKitService: deps.brandKitService,
      subjectService: deps.subjectService,
      dnsLookup: async () => [{ address: '142.250.180.4', family: 4 }],
      contactLinkSecret: TEST_JWT_SECRET,
      onWebPushSubscribed: async (sub) => {
        if (sub.contactId) {
          messagingStore.seedWebPushSubscription?.(sub.workspaceId, sub.contactId, {
            id: sub.id,
            endpoint: sub.endpoint,
            keys: sub.keys,
            expirationTime: sub.expirationTime,
          });
        }
      },
    });

    const app = await buildApiApp({
      ...deps,
      integrationsService,
      messagingService,
      seoService,
    });
    appsToClose.push(app);
    const token = await signAccessToken(
      { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    );

    // Rejects unauthenticated workspaceId without workspaceSlug/funnelSlug
    const untrustedWs = await app.inject({
      method: 'POST',
      url: '/api/v1/public/web-push/subscribe',
      payload: {
        workspaceId,
        endpoint: 'https://fcm.googleapis.com/fcm/send/token-1',
        keys: {
          p256dh: 'BOr9sW0examplePublicKeyValueForWebPush123456',
          auth: 'authSecret1234',
        },
        consentGranted: true,
      },
    });
    expect(untrustedWs.statusCode).toBe(400);

    // Rejects SSRF endpoint
    const ssrfSub = await app.inject({
      method: 'POST',
      url: '/api/v1/public/web-push/subscribe',
      payload: {
        workspaceSlug: 'glow-clinic-uk',
        endpoint: 'https://127.0.0.1/push',
        keys: {
          p256dh: 'BOr9sW0examplePublicKeyValueForWebPush123456',
          auth: 'authSecret1234',
        },
        consentGranted: true,
      },
    });
    expect(ssrfSub.statusCode).toBe(400);

    // Fails closed when messaging/send is called BEFORE contact has a web_push subscription
    const noSubSend = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: {
        contactId,
        channel: 'web_push',
        subject: 'Reminder',
        body: 'You have an upcoming appointment',
      },
    });
    expect(noSubSend.statusCode).toBe(400);
    expect(noSubSend.json().code).toBe('MISSING_WEB_PUSH_SUBSCRIPTION');

    // Rejects contactId without valid signed contactToken (403 INVALID_CONTACT_LINK_TOKEN)
    const unsignedContactSub = await app.inject({
      method: 'POST',
      url: '/api/v1/public/web-push/subscribe',
      payload: {
        workspaceSlug: 'glow-clinic-uk',
        contactId,
        endpoint: 'https://fcm.googleapis.com/fcm/send/token-unsigned',
        keys: {
          p256dh: 'BOr9sW0examplePublicKeyValueForWebPush123456',
          auth: 'authSecret1234',
        },
        consentGranted: true,
      },
    });
    expect(unsignedContactSub.statusCode).toBe(403);
    expect(unsignedContactSub.json().code).toBe('INVALID_CONTACT_LINK_TOKEN');

    const badTokenSub = await app.inject({
      method: 'POST',
      url: '/api/v1/public/web-push/subscribe',
      payload: {
        workspaceSlug: 'glow-clinic-uk',
        contactId,
        contactToken: 'tampered.token',
        endpoint: 'https://fcm.googleapis.com/fcm/send/token-tampered',
        keys: {
          p256dh: 'BOr9sW0examplePublicKeyValueForWebPush123456',
          auth: 'authSecret1234',
        },
        consentGranted: true,
      },
    });
    expect(badTokenSub.statusCode).toBe(403);

    // Anonymous subscription (no contactId) succeeds without contactToken
    const anonSub = await app.inject({
      method: 'POST',
      url: '/api/v1/public/web-push/subscribe',
      payload: {
        workspaceSlug: 'glow-clinic-uk',
        endpoint: 'https://fcm.googleapis.com/fcm/send/token-anon-1',
        keys: {
          p256dh: 'BOr9sW0examplePublicKeyValueForWebPush123456',
          auth: 'authSecret1234',
        },
        consentGranted: true,
      },
    });
    expect(anonSub.statusCode).toBe(201);
    expect(anonSub.json().subscription.contactId).toBeUndefined();

    // Public subscribe with contactId + valid HMAC contactToken resolved strictly via workspaceSlug
    const contactToken = createContactLinkToken({
      workspaceId,
      contactId,
      secret: TEST_JWT_SECRET,
    });
    const subOk = await app.inject({
      method: 'POST',
      url: '/api/v1/public/web-push/subscribe',
      payload: {
        workspaceSlug: 'glow-clinic-uk',
        contactId,
        contactToken,
        endpoint: 'https://fcm.googleapis.com/fcm/send/token-real-1',
        keys: {
          p256dh: 'BOr9sW0examplePublicKeyValueForWebPush123456',
          auth: 'authSecret1234',
        },
        consentGranted: true,
      },
    });
    expect(subOk.statusCode).toBe(201);
    expect(subOk.json().subscription.workspaceId).toBe(workspaceId);
    expect(subOk.json().subscription.status).toBe('ACTIVE');

    // Outbound messaging/send (channel: web_push) resolves subscription and enqueues outbox event
    const sendOk = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
      payload: {
        contactId,
        channel: 'web_push',
        subject: 'Reminder',
        body: 'See you at 14:00!',
        idempotencyKey: 'wp-send-1',
      },
    });
    expect(sendOk.statusCode).toBe(202);
    expect(sendOk.json().receipt.status).toBe('QUEUED');
    expect(sendOk.json().receipt.channel).toBe('web_push');
    expect(sendOk.json().receipt.provider).toBe('web_push');
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0]?.payload).toMatchObject({
      channel: 'web_push',
      provider: 'web_push',
      to: 'https://fcm.googleapis.com/fcm/send/token-real-1',
      subject: 'Reminder',
      body: 'See you at 14:00!',
      webPushSubscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/token-real-1',
        keys: {
          p256dh: 'BOr9sW0examplePublicKeyValueForWebPush123456',
          auth: 'authSecret1234',
        },
      },
    });
  });
});
