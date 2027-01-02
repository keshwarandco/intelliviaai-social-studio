import { describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../src/app.js';
import { signAccessToken } from '../src/plugins/auth-guard.js';
import {
  createBullMqStatsProvider,
  createEnvPlatformCredentials,
  createLiveIntegrationProbe,
} from '../src/config/server-wiring.js';
import { startApiServer } from '../src/server.js';
import { createCompositionTestDeps, TEST_JWT_SECRET, TEST_VAULT_KEY } from './helpers/composition-deps.js';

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
      { method: 'GET', url: '/api/v1/ads/campaigns' },
      { method: 'POST', url: '/api/v1/ads/campaigns' },
      { method: 'POST', url: '/api/v1/ads/boost' },
      { method: 'GET', url: '/api/v1/conversions' },
      { method: 'POST', url: '/api/v1/conversions' },
      { method: 'POST', url: '/api/v1/ai/copy' },
      { method: 'POST', url: '/api/v1/ai/video' },
      { method: 'POST', url: '/api/v1/ai/creative-pack' },
      { method: 'POST', url: '/api/v1/messaging/send' },
      { method: 'GET', url: '/api/v1/journeys' },
      { method: 'POST', url: '/api/v1/journeys' },
      { method: 'GET', url: '/api/v1/funnels' },
      { method: 'POST', url: '/api/v1/funnels' },
      { method: 'GET', url: '/api/v1/short-links' },
      { method: 'POST', url: '/api/v1/short-links' },
      { method: 'GET', url: '/api/v1/domains' },
      { method: 'POST', url: '/api/v1/domains' },
      { method: 'GET', url: '/api/v1/seo/articles' },
      { method: 'POST', url: '/api/v1/seo/articles' },
      { method: 'GET', url: '/api/v1/seo/gbp-reviews' },
      { method: 'POST', url: '/api/v1/seo/gbp-reviews/sync' },
      { method: 'GET', url: '/api/v1/attribution/summary' },
      { method: 'POST', url: '/api/v1/attribution/touchpoints' },
      { method: 'GET', url: '/api/v1/mobile/home-command' },
      { method: 'POST', url: '/api/v1/mobile/devices/register' },
      { method: 'POST', url: '/api/v1/mobile/alerts/dispatch' },
      { method: 'GET', url: '/api/v1/inbox/mailboxes' },
      { method: 'POST', url: '/api/v1/inbox/mailboxes/connect' },
      { method: 'GET', url: '/api/v1/workspace/residency' },
      { method: 'GET', url: '/api/v1/billing/agency-accounts' },
      { method: 'POST', url: '/api/v1/billing/agency-accounts' },
      { method: 'POST', url: '/api/v1/billing/agency-split-checkout' },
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

  it('maps createEnvPlatformCredentials keys accurately for Twilio, DLT SMS, and Resend', () => {
    const resolveCreds = createEnvPlatformCredentials({
      TWILIO_ACCOUNT_SID: 'AC123',
      TWILIO_AUTH_TOKEN: 'auth-tok',
      TWILIO_FROM_NUMBER: '+15551234567',
      DLT_SMS_API_KEY: 'dlt-key-1',
      DLT_SENDER_HEADER: 'INTLVA',
      DLT_ENTITY_ID: '110100000001',
      MSG91_API_KEY: 'msg91-key-1',
      RESEND_API_KEY: 're_test_123',
      RESEND_FROM_EMAIL: 'studio@intelliviaai.com',
      RUNWAY_API_KEY: 'rw_test_456',
    });

    expect(resolveCreds('twilio_sms')).toEqual({
      accountSid: 'AC123',
      authToken: 'auth-tok',
      from: '+15551234567',
    });
    expect(resolveCreds('smsgatewayhub_dlt')).toEqual({
      apiKey: 'dlt-key-1',
      senderHeader: 'INTLVA',
      dltEntityId: '110100000001',
    });
    expect(resolveCreds('msg91_dlt')).toEqual({
      apiKey: 'msg91-key-1',
      senderHeader: 'INTLVA',
      dltEntityId: '110100000001',
    });
    expect(resolveCreds('resend_email')).toEqual({
      apiKey: 're_test_123',
      fromEmail: 'studio@intelliviaai.com',
    });
    expect(resolveCreds('runway')).toEqual({
      apiKey: 'rw_test_456',
    });
  });

  it('fails fast on startApiServer when Redis config check hangs or rejects', async () => {
    const disconnectSpy = vi.fn();
    const quitSpy = vi.fn().mockResolvedValue('OK');

    await expect(
      startApiServer(
        {
          NODE_ENV: 'test',
          MONGODB_URI: 'mongodb://127.0.0.1:27017/intellivia_test',
          REDIS_URL: 'redis://127.0.0.1:6399',
          JWT_SECRET: TEST_JWT_SECRET,
          VAULT_MASTER_KEY: TEST_VAULT_KEY,
        },
        {
          redisTimeoutMs: 50,
          createRedisClient: () => ({
            on: vi.fn(),
            config: () => new Promise(() => undefined),
            ping: async () => 'PONG',
            llen: async () => 0,
            zcard: async () => 0,
            quit: quitSpy,
            disconnect: disconnectSpy,
          }),
        }
      )
    ).rejects.toThrow(/timed out/i);

    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });

  it('probes provider endpoints with bounded timeout and aggregates BullMQ depths', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: [] }), { status: 200 })
    );
    const probe = createLiveIntegrationProbe(fetchMock);
    const ok = await probe({
      workspaceId: 'ws-1',
      integrationId: 'int-1',
      provider: 'openai',
      authMode: 'byo_app_credentials',
      secrets: { apiKey: 'sk-test-123456789' },
    });
    expect(ok).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/models',
      expect.objectContaining({ method: 'GET' })
    );

    const statsProvider = createBullMqStatsProvider(
      {
        llen: async (key: string) => (key.endsWith(':wait') ? 2 : key.endsWith(':active') ? 1 : 0),
        zcard: async (key: string) => (key.endsWith(':failed') ? 3 : 0),
      },
      'intellivia:'
    );
    const stats = await statsProvider();
    expect(stats).toEqual({ waiting: 4, active: 2, failed: 6 });
  });

  it('defaults BillingRouterService checkout redirect URLs to /billing?status=...', async () => {
    const { BillingRouterService, InMemoryBillingStore } = await import(
      '../src/modules/billing/billing-router.service.js'
    );
    const { CreditLedgerService } = await import(
      '../src/modules/billing/credit-ledger.service.js'
    );
    const { InMemoryAtomicCreditStore } = await import(
      '../src/modules/billing/credit-ledger.store.js'
    );

    const stripeSpy = vi.fn().mockResolvedValue({
      sessionId: 'cs_default_1',
      url: 'https://checkout.stripe.com/c/pay/cs_default_1',
    });
    const service = new BillingRouterService({
      billingStore: new InMemoryBillingStore({
        'org-def': { billingCountry: 'GB', primaryCurrency: 'GBP', status: 'active' },
      }),
      creditLedger: new CreditLedgerService(new InMemoryAtomicCreditStore({ 'org-def': 100 })),
      webBaseUrl: 'https://app.intelliviaai.com',
      adapters: {
        createStripeCheckoutSession: stripeSpy,
        createRazorpayOrder: vi.fn(),
      },
    });

    await service.createCheckoutSession({
      organizationId: 'org-def',
      country: 'GB',
      planCode: 'starter',
      billingCycle: 'monthly',
    });

    expect(stripeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        successUrl: 'https://app.intelliviaai.com/billing?status=success',
        cancelUrl: 'https://app.intelliviaai.com/billing?status=canceled',
      })
    );
  });
});
