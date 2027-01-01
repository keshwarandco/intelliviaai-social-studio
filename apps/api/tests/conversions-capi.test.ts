import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import { ConversionEventModel } from '../src/models/conversion-event.model.js';
import type { EnqueueOutboxEventInput } from '../src/models/outbox-event.model.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { configureAuthGuard, signAccessToken } from '../src/plugins/auth-guard.js';
import { createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';
import {
  IntegrationsService,
  type IntegrationStore,
  type StoredWorkspaceIntegration,
} from '../src/modules/integrations/integrations.service.js';
import {
  CreditLedgerService,
  InMemoryAtomicCreditStore,
} from '../src/modules/billing/credit-ledger.service.js';
import {
  BillingRouterService,
  InMemoryBillingStore,
} from '../src/modules/billing/billing-router.service.js';
import { hashPiiForCapi } from '../src/modules/conversions/conversions.hasher.js';
import {
  ConversionsError,
  ConversionsService,
  InMemoryConversionEventStore,
  MongoConversionEventStore,
} from '../src/modules/conversions/conversions.service.js';
import { registerConversionRoutes } from '../src/modules/conversions/conversions.routes.js';

const TEST_VAULT_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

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

describe('Closed-Loop Conversions API (Meta CAPI + Google Enhanced Conversions)', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
  });

  function setupHarness(options?: { workspaceCurrency?: 'GBP' | 'USD' | undefined }) {
    const authStore = createInMemoryAuthStore();
    const uk = getRegulationProfile('GB');
    const orgId = new mongoose.Types.ObjectId().toHexString();
    const wsAId = new mongoose.Types.ObjectId().toHexString();
    const wsBId = new mongoose.Types.ObjectId().toHexString();
    const managerId = new mongoose.Types.ObjectId().toHexString();
    const creatorId = new mongoose.Types.ObjectId().toHexString();

    authStore.seedOrganization({
      id: orgId,
      name: 'Intellivia Conversions Org',
      slug: 'intellivia-capi-org',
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
    authStore.seedUser({
      id: managerId,
      email: 'manager@intelliviaai.com',
      passwordHash: 'not-used',
      name: 'Manager',
      defaultOrganizationId: orgId,
      defaultWorkspaceId: wsAId,
      status: 'active',
    });
    authStore.seedUser({
      id: creatorId,
      email: 'creator@intelliviaai.com',
      passwordHash: 'not-used',
      name: 'Creator',
      defaultOrganizationId: orgId,
      defaultWorkspaceId: wsAId,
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
      workspaceId: wsBId,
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

    const integrationsService = new IntegrationsService({
      vaultMasterKey: TEST_VAULT_KEY,
      store: createInMemoryIntegrationStore(),
    });
    const outboxEvents: EnqueueOutboxEventInput[] = [];
    const store = new InMemoryConversionEventStore();
    const conversionsService = new ConversionsService({
      store,
      integrationsService,
      getWorkspaceCurrency: async () =>
        options && 'workspaceCurrency' in options ? options.workspaceCurrency : 'GBP',
      enqueueOutbox: async (event) => {
        outboxEvents.push(event);
        return event;
      },
      now: () => new Date('2027-01-01T12:00:00.000Z'),
    });

    return {
      authStore,
      orgId,
      wsAId,
      wsBId,
      managerId,
      creatorId,
      integrationsService,
      store,
      conversionsService,
      outboxEvents,
    };
  }

  async function buildConversionsTestApp(harness: ReturnType<typeof setupHarness>) {
    const app = Fastify({ logger: false });
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: (input) => harness.authStore.resolveMembership(input),
    });
    registerConversionRoutes(app, { conversionsService: harness.conversionsService });
    await app.ready();
    appsToClose.push(app);
    return app;
  }

  it('normalizes and SHA-256 hashes PII matching Meta CAPI test vectors while omitting empty/invalid inputs', () => {
    const hashed = hashPiiForCapi({
      email: '  user@Example.com ',
      phone: '+44 7700 900-123',
      firstName: '  Jane-Marie ',
      lastName: " O'Connor ",
      country: 'GB',
      fbp: 'fb.1.1700000000.123456',
      fbc: 'fb.1.1700000000.AbCdEf',
      gclid: 'Cj0KCQiA-test-gclid',
      eventSourceUrl: 'https://shop.intelliviaai.com/checkout/success',
      valueMinor: 4999,
      currency: 'GBP',
      eventName: 'Purchase',
      eventTimeUnix: 1798804800,
    });

    expect(hashed.em).toBe('b4c9a289323b21a01c3e940f150eb9b8c542587f1abfd8f0e1cc1ffc5e475514');
    expect(hashed.em).toBe(sha256('user@example.com'));
    expect(hashed.ph).toBe(sha256('447700900123'));
    expect(hashed.fn).toBe(sha256('janemarie'));
    expect(hashed.ln).toBe(sha256('oconnor'));
    expect(hashed.country).toBe(sha256('gb'));
    expect(hashed).toMatchObject({
      fbp: 'fb.1.1700000000.123456',
      fbc: 'fb.1.1700000000.AbCdEf',
      gclid: 'Cj0KCQiA-test-gclid',
      eventSourceUrl: 'https://shop.intelliviaai.com/checkout/success',
      valueMinor: 4999,
      currency: 'GBP',
      eventName: 'Purchase',
      eventTimeUnix: 1798804800,
    });
    expect(hashed).not.toHaveProperty('email');
    expect(hashed).not.toHaveProperty('phone');
    expect(hashed).not.toHaveProperty('firstName');
    expect(hashed).not.toHaveProperty('lastName');

    const emptyOrInvalid = hashPiiForCapi({
      email: 'not-an-email',
      phone: '---12',
      firstName: '1234!',
      lastName: '   ',
      country: 'INVALID',
    });
    expect(emptyOrInvalid).toEqual({});
  });

  it('stores zero raw PII, queues conversion.dispatch.requested for configured Meta + Google integrations, and deduplicates atomically', async () => {
    const harness = setupHarness();
    await harness.integrationsService.createIntegration(harness.wsAId, {
      provider: 'meta_ads',
      authMode: 'system_user_token',
      accountExternalId: 'act_111',
      secrets: {
        accessToken: 'meta-ads-tok-111',
        capiAccessToken: 'meta-capi-secret-tok',
        pixelId: '987654321012345',
      },
    });
    await harness.integrationsService.createIntegration(harness.wsAId, {
      provider: 'google_ads',
      authMode: 'byo_app_credentials',
      accountExternalId: '1234567890',
      secrets: {
        refreshToken: 'g-refresh-secret',
        developerToken: 'g-dev-secret',
        customerId: '1234567890',
        conversionActionId: '4455667788',
      },
    });

    const ctxA = {
      workspaceId: harness.wsAId,
      organizationId: harness.orgId,
      userId: harness.managerId,
    };
    const contactId = new mongoose.Types.ObjectId().toHexString();
    const adCampaignId = new mongoose.Types.ObjectId().toHexString();

    const first = await harness.conversionsService.recordAndQueueConversion(ctxA, {
      idempotencyKey: 'order-1001',
      source: 'checkout_payment',
      eventName: 'Purchase',
      valueMinor: 9900,
      currency: 'GBP',
      contactId,
      adCampaignId,
      email: 'Buyer@Example.com',
      phone: '+44 7700 900123',
      firstName: 'Alice',
      lastName: 'Smith',
      country: 'GB',
      fbp: 'fb.1.1700000000.111',
      fbc: 'fb.1.1700000000.222',
      gclid: 'gclid-xyz',
      eventSourceUrl: 'https://intelliviaai.com/thank-you',
    });

    expect(first.deduped).toBe(false);
    expect(first.conversion.dispatchStatus).toBe('queued');
    expect(first.conversion.destinations).toEqual(['meta_capi', 'google_enhanced_conversions']);
    expect(first.conversion.hashedUserData).toEqual({
      em: sha256('buyer@example.com'),
      ph: sha256('447700900123'),
      fn: sha256('alice'),
      ln: sha256('smith'),
      country: sha256('gb'),
    });

    const serializedConversion = JSON.stringify(first.conversion);
    expect(serializedConversion).not.toContain('Buyer@Example.com');
    expect(serializedConversion).not.toContain('buyer@example.com');
    expect(serializedConversion).not.toContain('7700');
    expect(serializedConversion).not.toContain('Alice');
    expect(serializedConversion).not.toContain('Smith');

    expect(harness.outboxEvents).toHaveLength(1);
    const outbox = harness.outboxEvents[0]!;
    expect(outbox.eventType).toBe('conversion.dispatch.requested');
    expect(outbox.aggregateType).toBe('ConversionEvent');
    expect(outbox.payload).toMatchObject({
      conversionId: first.conversion.id,
      workspaceId: harness.wsAId,
      eventName: 'Purchase',
      valueMinor: 9900,
      currency: 'GBP',
      fbp: 'fb.1.1700000000.111',
      fbc: 'fb.1.1700000000.222',
      gclid: 'gclid-xyz',
      eventSourceUrl: 'https://intelliviaai.com/thank-you',
      destinations: ['meta_capi', 'google_enhanced_conversions'],
      hashedUserData: {
        em: sha256('buyer@example.com'),
        ph: sha256('447700900123'),
        fn: sha256('alice'),
        ln: sha256('smith'),
        country: sha256('gb'),
      },
    });
    const serializedOutbox = JSON.stringify(outbox);
    expect(serializedOutbox).not.toContain('Buyer@Example.com');
    expect(serializedOutbox).not.toContain('7700');
    expect(serializedOutbox).not.toContain('meta-capi-secret-tok');
    expect(serializedOutbox).not.toContain('g-refresh-secret');
    expect(serializedOutbox).not.toContain('g-dev-secret');

    // Replay same idempotencyKey in same workspace -> deduped: true, no new outbox event
    const replay = await harness.conversionsService.recordAndQueueConversion(ctxA, {
      idempotencyKey: 'order-1001',
      source: 'checkout_payment',
      eventName: 'Purchase',
      valueMinor: 9900,
      currency: 'GBP',
      email: 'Buyer@Example.com',
    });
    expect(replay.deduped).toBe(true);
    expect(replay.conversion.id).toBe(first.conversion.id);
    expect(harness.outboxEvents).toHaveLength(1);

    // Same idempotencyKey in Workspace B -> isolated, inserts independently
    const ctxB = {
      workspaceId: harness.wsBId,
      organizationId: harness.orgId,
      userId: harness.managerId,
    };
    const wsBResult = await harness.conversionsService.recordAndQueueConversion(ctxB, {
      idempotencyKey: 'order-1001',
      source: 'api',
      eventName: 'Lead',
      email: 'lead-b@example.com',
    });
    expect(wsBResult.deduped).toBe(false);
    expect(wsBResult.conversion.workspaceId).toBe(harness.wsBId);
    expect(wsBResult.conversion.id).not.toBe(first.conversion.id);

    const listA = await harness.conversionsService.listConversions(harness.wsAId);
    expect(listA).toHaveLength(1);
    expect(listA[0]?.id).toBe(first.conversion.id);
  });

  it('resolves workspace defaultCurrency when valueMinor omits currency, and fails 400 when neither exists or ObjectId refs are malformed', async () => {
    const harnessWithCurrency = setupHarness({ workspaceCurrency: 'USD' });
    const ctx = {
      workspaceId: harnessWithCurrency.wsAId,
      organizationId: harnessWithCurrency.orgId,
      userId: harnessWithCurrency.managerId,
    };

    const resolved = await harnessWithCurrency.conversionsService.recordAndQueueConversion(ctx, {
      idempotencyKey: 'val-no-curr-1',
      eventName: 'Purchase',
      valueMinor: 2500,
      email: 'payer@example.com',
    });
    expect(resolved.conversion.valueMinor).toBe(2500);
    expect(resolved.conversion.currency).toBe('USD');
    expect(resolved.conversion.dispatchStatus).toBe('skipped_no_destination');
    expect(harnessWithCurrency.outboxEvents).toHaveLength(0);

    const harnessNoCurrency = setupHarness({ workspaceCurrency: undefined });
    await expect(
      harnessNoCurrency.conversionsService.recordAndQueueConversion(
        {
          workspaceId: harnessNoCurrency.wsAId,
          organizationId: harnessNoCurrency.orgId,
        },
        {
          idempotencyKey: 'val-no-curr-2',
          eventName: 'Purchase',
          valueMinor: 2500,
        }
      )
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'CURRENCY_REQUIRED',
    });

    await expect(
      harnessWithCurrency.conversionsService.recordAndQueueConversion(ctx, {
        idempotencyKey: 'bad-contact-ref',
        eventName: 'Lead',
        contactId: 'not-an-objectid',
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });

    await expect(
      harnessWithCurrency.conversionsService.recordAndQueueConversion(ctx, {
        idempotencyKey: 'bad-campaign-ref',
        eventName: 'Lead',
        adCampaignId: 'bad-campaign-id',
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
  });

  it('requires active Pixel+CAPI token / CustomerId+ConversionAction when destinations are explicitly requested', async () => {
    const harness = setupHarness();
    // meta_ads configured ONLY for ads (no pixelId)
    await harness.integrationsService.createIntegration(harness.wsAId, {
      provider: 'meta_ads',
      authMode: 'system_user_token',
      accountExternalId: 'act_222',
      secrets: { accessToken: 'tok-ads-only', adAccountId: 'act_222' },
    });

    await expect(
      harness.conversionsService.recordAndQueueConversion(
        { workspaceId: harness.wsAId, organizationId: harness.orgId },
        {
          idempotencyKey: 'explicit-dest-missing-pixel',
          eventName: 'Purchase',
          destinations: ['meta_capi'],
          email: 'test@example.com',
        }
      )
    ).rejects.toThrow(ConversionsError);
  });

  it('enforces MongoConversionEventStore atomic duplicate-key handling, tenantPlugin, and hashedUserData validation', async () => {
    await expect(ConversionEventModel.find({ eventName: 'Purchase' })).rejects.toThrow(
      MissingTenantScopeError
    );

    const invalidPiiDoc = new ConversionEventModel({
      workspaceId: new mongoose.Types.ObjectId(),
      organizationId: new mongoose.Types.ObjectId(),
      idempotencyKey: 'raw-pii-guard',
      source: 'api',
      eventName: 'Purchase',
      eventTimeUnix: 1798804800,
      hashedUserData: { em: 'raw@example.com' },
    });
    await expect(invalidPiiDoc.validate()).rejects.toThrow();

    const wsId = new mongoose.Types.ObjectId().toHexString();
    const orgId = new mongoose.Types.ObjectId().toHexString();
    const existingId = new mongoose.Types.ObjectId();
    const now = new Date();
    const existingDoc = {
      _id: existingId,
      workspaceId: new mongoose.Types.ObjectId(wsId),
      organizationId: new mongoose.Types.ObjectId(orgId),
      idempotencyKey: 'dup-race-key',
      source: 'api' as const,
      eventName: 'Purchase',
      eventTimeUnix: 1798804800,
      hashedUserData: { em: sha256('user@example.com') },
      destinations: [],
      dispatchStatus: 'skipped_no_destination' as const,
      createdAt: now,
      updatedAt: now,
    };

    const dupError = Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
    vi.spyOn(ConversionEventModel, 'create').mockRejectedValueOnce(dupError);
    vi.spyOn(ConversionEventModel, 'findOne').mockImplementationOnce(
      () => ({ lean: async () => existingDoc }) as unknown as ReturnType<typeof ConversionEventModel.findOne>
    );

    const mongoStore = new MongoConversionEventStore();
    const result = await mongoStore.createOnce({
      workspaceId: wsId,
      organizationId: orgId,
      idempotencyKey: 'dup-race-key',
      source: 'api',
      eventName: 'Purchase',
      eventTimeUnix: 1798804800,
      hashedUserData: { em: sha256('user@example.com') },
      destinations: [],
      dispatchStatus: 'skipped_no_destination',
    });

    expect(result.inserted).toBe(false);
    expect(result.event.id).toBe(existingId.toHexString());
  });

  it('enforces RBAC (ads:manage / ads:read) on /api/v1/conversions routes', async () => {
    const harness = setupHarness();
    await harness.integrationsService.createIntegration(harness.wsAId, {
      provider: 'meta_ads',
      authMode: 'system_user_token',
      accountExternalId: 'act_333',
      secrets: { accessToken: 'tok-333', pixelId: '1122334455' },
    });
    const app = await buildConversionsTestApp(harness);

    const creatorToken = await signAccessToken(
      { userId: harness.creatorId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );
    const managerToken = await signAccessToken(
      { userId: harness.managerId, organizationId: harness.orgId, defaultWorkspaceId: harness.wsAId },
      TEST_JWT_SECRET
    );

    const deniedPost = await app.inject({
      method: 'POST',
      url: '/api/v1/conversions',
      headers: {
        authorization: `Bearer ${creatorToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: {
        idempotencyKey: 'http-capi-1',
        eventName: 'Lead',
        email: 'lead@example.com',
      },
    });
    expect(deniedPost.statusCode).toBe(403);

    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/v1/conversions',
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: {
        idempotencyKey: 'http-capi-1',
        eventName: 'Lead',
        email: 'Lead@Example.com',
        phone: '+1 555 234 5678',
      },
    });
    expect(createdRes.statusCode).toBe(201);
    expect(createdRes.json()).toMatchObject({
      deduped: false,
      conversion: {
        eventName: 'Lead',
        destinations: ['meta_capi'],
        dispatchStatus: 'queued',
        hashedUserData: {
          em: sha256('lead@example.com'),
          ph: sha256('15552345678'),
        },
      },
    });

    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/v1/conversions',
      headers: {
        authorization: `Bearer ${managerToken}`,
        'x-workspace-id': harness.wsAId,
      },
      payload: {
        idempotencyKey: 'http-capi-1',
        eventName: 'Lead',
        email: 'Lead@Example.com',
      },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json().deduped).toBe(true);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/conversions',
      headers: {
        authorization: `Bearer ${creatorToken}`,
        'x-workspace-id': harness.wsAId,
      },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().conversions).toHaveLength(1);
  });

  it('emits optional best-effort conversion on qualifying Stripe checkout webhook without breaking unconfigured billing flows', async () => {
    const harness = setupHarness();
    await harness.integrationsService.createIntegration(harness.wsAId, {
      provider: 'meta_ads',
      authMode: 'system_user_token',
      accountExternalId: 'act_444',
      secrets: { accessToken: 'tok-444', pixelId: '9988776655' },
    });

    const webhookSecret = 'whsec_test_conversions_secret';
    const now = new Date('2027-01-01T12:00:00.000Z');
    const billingService = new BillingRouterService({
      billingStore: new InMemoryBillingStore({
        [harness.orgId]: { billingCountry: 'GB', primaryCurrency: 'GBP', status: 'active' },
      }),
      creditLedger: new CreditLedgerService(new InMemoryAtomicCreditStore({ [harness.orgId]: 0 })),
      stripeWebhookSecret: webhookSecret,
      conversionsService: harness.conversionsService,
      now: () => now,
    });

    const rawBody = JSON.stringify({
      id: 'evt_stripe_conv_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_1',
          mode: 'payment',
          payment_status: 'paid',
          payment_intent: 'pi_conv_1',
          amount_total: 4900,
          currency: 'gbp',
          customer_details: {
            email: 'CheckoutUser@Example.com',
            phone: '+44 7700 900999',
          },
          metadata: {
            organizationId: harness.orgId,
            workspaceId: harness.wsAId,
            planCode: 'credit_pack_1000',
            billingCycle: 'monthly',
            fbp: 'fb.1.1700000000.999',
          },
        },
      },
    });
    const ts = Math.floor(now.getTime() / 1000);
    const sig = createHash('sha256');
    void sig;
    const { createHmac } = await import('node:crypto');
    const hmac = createHmac('sha256', webhookSecret).update(`${ts}.${rawBody}`).digest('hex');

    const res = await billingService.handleStripeWebhook(rawBody, `t=${ts},v1=${hmac}`);
    expect(res.received).toBe(true);
    expect(res.creditsGranted).toBe(1000);

    const conversions = await harness.conversionsService.listConversions(harness.wsAId);
    expect(conversions).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      source: 'checkout_payment',
      eventName: 'Purchase',
      valueMinor: 4900,
      currency: 'GBP',
      fbp: 'fb.1.1700000000.999',
      hashedUserData: {
        em: sha256('checkoutuser@example.com'),
        ph: sha256('447700900999'),
      },
    });

    // Even if conversionsService throws, webhook still succeeds cleanly
    const failingBillingService = new BillingRouterService({
      billingStore: new InMemoryBillingStore({
        [harness.orgId]: { billingCountry: 'GB', primaryCurrency: 'GBP', status: 'active' },
      }),
      creditLedger: new CreditLedgerService(new InMemoryAtomicCreditStore({ [harness.orgId]: 0 })),
      stripeWebhookSecret: webhookSecret,
      conversionsService: {
        async recordAndQueueConversion() {
          throw new Error('Simulated CAPI failure');
        },
      },
      now: () => now,
    });
    const rawBody2 = rawBody.replace('evt_stripe_conv_1', 'evt_stripe_conv_2').replace('pi_conv_1', 'pi_conv_2');
    const hmac2 = createHmac('sha256', webhookSecret).update(`${ts}.${rawBody2}`).digest('hex');
    const res2 = await failingBillingService.handleStripeWebhook(rawBody2, `t=${ts},v1=${hmac2}`);
    expect(res2.received).toBe(true);
    expect(res2.creditsGranted).toBe(1000);
  });
});
