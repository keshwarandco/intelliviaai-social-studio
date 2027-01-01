import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import mongoose from 'mongoose';
import { getRegulationProfile } from '@intellivia/shared';
import { SocialPostModel } from '../src/models/social-post.model.js';
import { OutboxEventModel } from '../src/models/outbox-event.model.js';
import { DeliveryReceiptModel } from '../src/models/delivery-receipt.model.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import { configureAuthGuard, signAccessToken } from '../src/plugins/auth-guard.js';
import { createInMemoryAuthStore, TEST_JWT_SECRET } from './helpers/auth-test-app.js';
import {
  InMemorySocialPostStore,
  SocialPostService,
  SocialPostStateMachine,
} from '../src/modules/social/social-post.service.js';
import { registerSocialRoutes } from '../src/modules/social/social.routes.js';
import {
  InMemoryMessagingStore,
  MessagingService,
} from '../src/modules/messaging/messaging.service.js';
import { registerMessagingRoutes } from '../src/modules/messaging/messaging.routes.js';
import {
  CreditLedgerService,
  InMemoryAtomicCreditStore,
} from '../src/modules/billing/credit-ledger.service.js';
import { IntegrationsService, type IntegrationStore, type StoredWorkspaceIntegration } from '../src/modules/integrations/integrations.service.js';

const TEST_VAULT_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function createSimpleInMemoryIntegrationStore(): IntegrationStore {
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

describe('SocialPost, OutboxEvent, DeliveryReceipt models & SocialPostStateMachine', () => {
  it('attaches tenantPlugin to SocialPostModel, OutboxEventModel, and DeliveryReceiptModel', async () => {
    await expect(SocialPostModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(OutboxEventModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(DeliveryReceiptModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
  });

  it('strictly throws when transitioning to PUBLISHED without verified non-empty externalPostId', () => {
    expect(() => SocialPostStateMachine.transition('DISPATCHING', 'PUBLISHED')).toThrow(/externalPostId/i);
    expect(() =>
      SocialPostStateMachine.transition('DISPATCHING', 'PUBLISHED', { externalPostId: '   ' })
    ).toThrow(/externalPostId/i);
    expect(() =>
      SocialPostStateMachine.transition('DISPATCHING', 'PUBLISHED', {
        targetResults: [
          { provider: 'meta_fb', externalPostId: 'fb_1' },
          { provider: 'meta_ig', externalPostId: '' },
        ],
      })
    ).toThrow(/externalPostId/i);
    expect(() =>
      SocialPostStateMachine.transition('DISPATCHING', 'PUBLISHED', {
        targetResults: [
          { provider: 'meta_fb', status: 'PENDING', externalPostId: 'fb_1' },
        ],
      })
    ).toThrow(/externalPostId/i);
    expect(() =>
      SocialPostStateMachine.transition('DISPATCHING', 'PUBLISHED', {
        targetResults: [
          { provider: 'meta_fb', status: 'DISPATCHING', externalPostId: 'fb_1' },
        ],
      })
    ).toThrow(/externalPostId/i);

    expect(
      SocialPostStateMachine.transition('DISPATCHING', 'PUBLISHED', {
        targetResults: [{ provider: 'meta_fb', status: 'PUBLISHED', externalPostId: 'fb_1' }],
      })
    ).toBe('PUBLISHED');

    expect(
      SocialPostStateMachine.transition('DISPATCHING', 'PUBLISHED', { externalPostId: 'fb_1' })
    ).toBe('PUBLISHED');

    // Invalid state transition throws
    expect(() => SocialPostStateMachine.transition('DRAFT', 'PUBLISHED', { externalPostId: 'x' })).toThrow();
    expect(() => SocialPostStateMachine.transition('PUBLISHED', 'DRAFT')).toThrow();
  });
});

describe('Social & Messaging HTTP routes (RBAC, outbox, compliance preflight, credits)', () => {
  const appsToClose: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      await appsToClose.pop()?.close();
    }
  });

  async function buildSocialMessagingTestApp(nowUtc = new Date('2027-01-01T12:00:00Z')) {
    const authStore = createInMemoryAuthStore();
    const orgAId = new mongoose.Types.ObjectId().toHexString();
    const wsAId = new mongoose.Types.ObjectId().toHexString();
    const wsBId = new mongoose.Types.ObjectId().toHexString();
    const orgBId = new mongoose.Types.ObjectId().toHexString();

    const creatorId = new mongoose.Types.ObjectId().toHexString();
    const approverId = new mongoose.Types.ObjectId().toHexString();
    const adminId = new mongoose.Types.ObjectId().toHexString();
    const ownerBId = new mongoose.Types.ObjectId().toHexString();

    const gb = getRegulationProfile('GB');
    authStore.seedOrganization({
      id: orgAId,
      name: 'Org A',
      slug: 'org-a',
      dataRegion: gb.dataRegion,
      billingCountry: 'GB',
      primaryCurrency: gb.currency,
      creditBalance: 10,
      status: 'active',
      ownerUserId: adminId,
    });
    authStore.seedWorkspace({
      id: wsAId,
      organizationId: orgAId,
      name: 'WS A',
      slug: 'ws-a',
      country: 'GB',
      currency: gb.currency,
      timezone: gb.defaultTimezone,
      locale: gb.defaultLocale,
      dataRegion: gb.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: creatorId,
      role: 'CREATOR',
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: approverId,
      role: 'APPROVER',
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgAId,
      workspaceId: wsAId,
      userId: adminId,
      role: 'WORKSPACE_ADMIN',
      status: 'active',
    });

    authStore.seedOrganization({
      id: orgBId,
      name: 'Org B',
      slug: 'org-b',
      dataRegion: gb.dataRegion,
      billingCountry: 'GB',
      primaryCurrency: gb.currency,
      creditBalance: 10,
      status: 'active',
      ownerUserId: ownerBId,
    });
    authStore.seedWorkspace({
      id: wsBId,
      organizationId: orgBId,
      name: 'WS B',
      slug: 'ws-b',
      country: 'GB',
      currency: gb.currency,
      timezone: gb.defaultTimezone,
      locale: gb.defaultLocale,
      dataRegion: gb.dataRegion,
      status: 'active',
    });
    authStore.seedMembership({
      organizationId: orgBId,
      workspaceId: wsBId,
      userId: ownerBId,
      role: 'ORG_OWNER',
      status: 'active',
    });

    const outboxEvents: Array<Record<string, unknown>> = [];
    const enqueueOutbox = vi.fn(async (input: Record<string, unknown>) => {
      outboxEvents.push(input);
      return input as never;
    });

    const socialStore = new InMemorySocialPostStore();
    const socialPostService = new SocialPostService({
      store: socialStore,
      enqueueOutbox,
    });

    const messagingStore = new InMemoryMessagingStore();
    messagingStore.seedWorkspaceConfig(wsAId, {
      country: 'GB',
      emailDkimVerified: true,
      a2p10dlcApproved: true,
    });

    const contactAllowedId = new mongoose.Types.ObjectId().toHexString();
    const contactOptOutId = new mongoose.Types.ObjectId().toHexString();
    const contactMissingFieldsId = new mongoose.Types.ObjectId().toHexString();
    messagingStore.seedContact(wsAId, {
      id: contactAllowedId,
      email: 'allowed@example.com',
      phone: '+447700900123',
      country: 'GB',
      timezone: 'Europe/London',
      smsOptIn: true,
      emailOptIn: true,
      whatsappOptIn: true,
      rcsOptIn: true,
    });
    messagingStore.seedContact(wsAId, {
      id: contactOptOutId,
      email: 'optout@example.com',
      phone: '+447700900124',
      country: 'GB',
      timezone: 'Europe/London',
      smsOptIn: false,
      emailOptIn: false,
      whatsappOptIn: false,
    });
    messagingStore.seedContact(wsAId, {
      id: contactMissingFieldsId,
      country: 'GB',
      timezone: 'Europe/London',
      smsOptIn: true,
      emailOptIn: true,
      whatsappOptIn: true,
      rcsOptIn: true,
    });

    const creditStore = new InMemoryAtomicCreditStore({ [orgAId]: 10 });
    const creditLedger = new CreditLedgerService(creditStore);
    const integrationStore = createSimpleInMemoryIntegrationStore();
    const integrationsService = new IntegrationsService({
      store: integrationStore,
      vaultMasterKey: TEST_VAULT_KEY,
      getPlatformCredentials: (provider) => {
        if (provider === 'resend_email') return { apiKey: 'platform_resend_key' };
        if (provider === 'twilio_sms') return { accountSid: 'AC_plat', authToken: 'tok', from: 'INTELLIVIA' };
        return null;
      },
    });

    const messagingService = new MessagingService({
      store: messagingStore,
      creditLedger,
      integrationsService,
      enqueueOutbox,
      now: () => nowUtc,
    });

    const app = Fastify({ logger: false });
    await app.register(cookie);
    configureAuthGuard(app, {
      jwtSecret: TEST_JWT_SECRET,
      resolveMembership: (input) => authStore.resolveMembership(input),
    });

    registerSocialRoutes(app, { socialPostService });
    registerMessagingRoutes(app, { messagingService });
    await app.ready();
    appsToClose.push(app);

    const creatorToken = await signAccessToken(
      { userId: creatorId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const approverToken = await signAccessToken(
      { userId: approverId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const adminToken = await signAccessToken(
      { userId: adminId, organizationId: orgAId, defaultWorkspaceId: wsAId },
      TEST_JWT_SECRET
    );
    const ownerBToken = await signAccessToken(
      { userId: ownerBId, organizationId: orgBId, defaultWorkspaceId: wsBId },
      TEST_JWT_SECRET
    );

    return {
      app,
      orgAId,
      wsAId,
      wsBId,
      creatorToken,
      approverToken,
      adminToken,
      ownerBToken,
      outboxEvents,
      enqueueOutbox,
      creditLedger,
      integrationsService,
      messagingStore,
      messagingService,
      socialStore,
      socialPostService,
      contactAllowedId,
      contactOptOutId,
      contactMissingFieldsId,
    };
  }

  it('enforces CREATOR vs APPROVER RBAC on social workflow and enqueues OutboxEvent on schedule', async () => {
    const {
      app,
      wsAId,
      creatorToken,
      approverToken,
      ownerBToken,
      outboxEvents,
    } = await buildSocialMessagingTestApp();

    // Creator drafts and submits
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/social/posts',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsAId },
      payload: {
        caption: 'Spring launch post',
        targets: [{ provider: 'meta_fb', integrationId: 'int-fb-1' }],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const postId = createRes.json().post.id as string;
    expect(createRes.json().post.state).toBe('DRAFT');

    const submitRes = await app.inject({
      method: 'POST',
      url: `/api/v1/social/posts/${postId}/submit`,
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsAId },
    });
    expect(submitRes.statusCode).toBe(200);
    expect(submitRes.json().post.state).toBe('PENDING_APPROVAL');

    // Creator is strictly denied on /approve and /schedule -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/social/posts/${postId}/approve`,
          headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsAId },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/social/posts/${postId}/schedule`,
          headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsAId },
          payload: { scheduledAt: '2027-01-02T10:00:00Z' },
        })
      ).statusCode
    ).toBe(403);

    // Cross-tenant owner B cannot access workspace A post -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/social/posts/${postId}/approve`,
          headers: { authorization: `Bearer ${ownerBToken}`, 'x-workspace-id': wsAId },
        })
      ).statusCode
    ).toBe(403);

    // Approver approves and schedules
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/social/posts/${postId}/approve`,
      headers: { authorization: `Bearer ${approverToken}`, 'x-workspace-id': wsAId },
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().post.state).toBe('APPROVED');

    const scheduleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/social/posts/${postId}/schedule`,
      headers: { authorization: `Bearer ${approverToken}`, 'x-workspace-id': wsAId },
      payload: { scheduledAt: '2027-01-02T10:00:00Z' },
    });
    expect(scheduleRes.statusCode).toBe(200);
    expect(scheduleRes.json().post.state).toBe('SCHEDULED');

    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0].eventType).toBe('social.post.scheduled');
    expect(outboxEvents[0].aggregateId).toBe(postId);

    // GET list returns the post
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/social/posts',
      headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsAId },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().posts).toHaveLength(1);
  });

  it('enforces compliance preflight, BYOK credit bypass, and truthful DeliveryReceipt on POST /api/v1/messaging/send', async () => {
    // 12:00 UTC is allowed in GB (08:00-20:00 GMT)
    const {
      app,
      orgAId,
      wsAId,
      creatorToken,
      adminToken,
      outboxEvents,
      creditLedger,
      integrationsService,
      contactAllowedId,
      contactOptOutId,
    } = await buildSocialMessagingTestApp(new Date('2027-01-01T12:00:00Z'));

    // CREATOR lacks messaging:send -> 403
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/messaging/send',
          headers: { authorization: `Bearer ${creatorToken}`, 'x-workspace-id': wsAId },
          payload: { contactId: contactAllowedId, channel: 'email', subject: 'Hi', body: 'Hello' },
        })
      ).statusCode
    ).toBe(403);

    // Opt-out contact -> blocked cleanly with FAILED receipt, zero credits deducted, zero outbox events
    const blockedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: { contactId: contactOptOutId, channel: 'email', subject: 'Hi', body: 'Hello' },
    });
    expect(blockedRes.statusCode).toBe(422);
    expect(blockedRes.json().receipt.status).toBe('FAILED');
    expect(blockedRes.json().receipt.errorCode).toBe('MISSING_OPT_IN');
    expect(await creditLedger.getBalance(orgAId)).toBe(10);
    expect(outboxEvents).toHaveLength(0);

    // Allowed platform-managed email -> deducts 1 credit, creates QUEUED receipt, enqueues outbox
    const queuedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'email',
        subject: 'Launch',
        body: 'Welcome!',
        replyToToken: 'thread_123',
      },
    });
    expect(queuedRes.statusCode).toBe(202);
    expect(queuedRes.json().receipt.status).toBe('QUEUED');
    expect(queuedRes.json().receipt.byokBypass).toBe(false);
    expect(await creditLedger.getBalance(orgAId)).toBe(9);
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0].eventType).toBe('messaging.dispatch.requested');

    // Configure BYOK Resend integration -> deducts 0 credits
    await integrationsService.createIntegration(wsAId, {
      provider: 'resend_email',
      authMode: 'byo_app_credentials',
      secrets: { apiKey: 'byok_resend_key' },
    });
    const byokRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'email',
        subject: 'BYOK Launch',
        body: 'Using own key',
      },
    });
    expect(byokRes.statusCode).toBe(202);
    expect(byokRes.json().receipt.status).toBe('QUEUED');
    expect(byokRes.json().receipt.byokBypass).toBe(true);
    expect(await creditLedger.getBalance(orgAId)).toBe(9);
    expect(outboxEvents).toHaveLength(2);
  });

  it('records DEFERRED receipt without deducting credits during quiet hours', async () => {
    // 22:00 UTC is outside GB 08:00-20:00 GMT quiet hours
    const {
      app,
      orgAId,
      wsAId,
      adminToken,
      outboxEvents,
      creditLedger,
      contactAllowedId,
    } = await buildSocialMessagingTestApp(new Date('2027-01-01T22:00:00Z'));

    const deferredRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'sms',
        body: 'Late night promo',
      },
    });
    expect(deferredRes.statusCode).toBe(202);
    expect(deferredRes.json().receipt.status).toBe('DEFERRED');
    expect(deferredRes.json().receipt.errorCode).toBe('QUIET_HOURS_DEFERRED');
    expect(deferredRes.json().receipt.deferUntilUtc).toBeDefined();
    expect(await creditLedger.getBalance(orgAId)).toBe(10);
    expect(outboxEvents).toHaveLength(0);
  });

  it('handles idempotent retry without refunding credit, rolls back orphaned QUEUED receipt on outbox failure, validates channel/provider & required fields, and forwards payload fields', async () => {
    const {
      app,
      orgAId,
      wsAId,
      adminToken,
      outboxEvents,
      enqueueOutbox,
      creditLedger,
      integrationsService,
      messagingStore,
      contactAllowedId,
      contactMissingFieldsId,
    } = await buildSocialMessagingTestApp(new Date('2027-01-01T12:00:00Z'));

    // 1. Channel/provider mismatch -> 400 CHANNEL_PROVIDER_MISMATCH
    const mismatchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'email',
        provider: 'twilio_sms',
        subject: 'Mismatch',
        body: 'Should fail',
      },
    });
    expect(mismatchRes.statusCode).toBe(400);
    expect(mismatchRes.json().code).toBe('CHANNEL_PROVIDER_MISMATCH');
    expect(await creditLedger.getBalance(orgAId)).toBe(10);

    // 2. Missing email/subject/phone -> 400 before reserving credits
    const missingEmailRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactMissingFieldsId,
        channel: 'email',
        subject: 'No email on contact',
        body: 'Hello',
      },
    });
    expect(missingEmailRes.statusCode).toBe(400);

    const missingSubjectRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'email',
        body: 'Missing subject',
      },
    });
    expect(missingSubjectRes.statusCode).toBe(400);

    const missingPhoneRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactMissingFieldsId,
        channel: 'sms',
        body: 'No phone on contact',
      },
    });
    expect(missingPhoneRes.statusCode).toBe(400);
    expect(await creditLedger.getBalance(orgAId)).toBe(10);

    // 3. Configure BYO secrets with fromEmail/senderHeader/dltEntityId on platform/integration or SMS
    await integrationsService.createIntegration(wsAId, {
      provider: 'twilio_sms',
      authMode: 'platform_managed',
      status: 'active',
      metadata: { dltEntityId: 'ENT_META_1' },
    });
    await integrationsService.createIntegration(wsAId, {
      provider: 'resend_email',
      authMode: 'byo_app_credentials',
      secrets: { apiKey: 're_live', fromEmail: 'sender@brand.example' },
    });

    const firstSend = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'email',
        subject: 'Forwarded payload',
        body: 'Hello!',
        replyToToken: 'tok_fwd_1',
        idempotencyKey: 'idem-email-1',
      },
    });
    expect(firstSend.statusCode).toBe(202);
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0].payload).toMatchObject({
      country: 'GB',
      from: 'sender@brand.example',
      replyToToken: 'tok_fwd_1',
    });

    // Forwarded senderHeader & country for SMS
    const smsSend = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'sms',
        body: 'SMS payload test',
        senderHeader: 'BRANDX',
        idempotencyKey: 'idem-sms-1',
      },
    });
    expect(smsSend.statusCode).toBe(202);
    expect(await creditLedger.getBalance(orgAId)).toBe(9);
    expect(outboxEvents[1].payload).toMatchObject({
      country: 'GB',
      senderHeader: 'BRANDX',
    });

    // 4. Idempotent retry on same idempotencyKey MUST NOT refund credit or duplicate outbox
    const refundSpy = vi.spyOn(creditLedger, 'refundReservation');
    const retryRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'sms',
        body: 'SMS payload test',
        senderHeader: 'BRANDX',
        idempotencyKey: 'idem-sms-1',
      },
    });
    expect(retryRes.statusCode).toBe(202);
    expect(retryRes.json().receipt.id).toBe(smsSend.json().receipt.id);
    expect(retryRes.json().receipt.status).toBe('QUEUED');
    expect(refundSpy).not.toHaveBeenCalled();
    expect(await creditLedger.getBalance(orgAId)).toBe(9);
    expect(outboxEvents).toHaveLength(2);
    refundSpy.mockRestore();

    // 5. Concurrent duplicate-key 409 on createDeliveryReceipt returns existing receipt without refunding winner's credit
    const originalFind = messagingStore.findReceiptByIdempotencyKey.bind(messagingStore);
    const findSpy = vi
      .spyOn(messagingStore, 'findReceiptByIdempotencyKey')
      .mockResolvedValueOnce(null)
      .mockImplementation(originalFind);
    const concurrentRefundSpy = vi.spyOn(creditLedger, 'refundReservation');
    const concurrentRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'sms',
        body: 'SMS payload test',
        idempotencyKey: 'idem-sms-1',
      },
    });
    expect(concurrentRes.statusCode).toBe(202);
    expect(concurrentRes.json().receipt.id).toBe(smsSend.json().receipt.id);
    expect(concurrentRefundSpy).not.toHaveBeenCalled();
    expect(await creditLedger.getBalance(orgAId)).toBe(9);
    findSpy.mockRestore();
    concurrentRefundSpy.mockRestore();

    // 6. Outbox failure rolls back orphaned QUEUED receipt to FAILED and refunds credit
    enqueueOutbox.mockRejectedValueOnce(new Error('Mongo outbox down'));
    const failRes = await app.inject({
      method: 'POST',
      url: '/api/v1/messaging/send',
      headers: { authorization: `Bearer ${adminToken}`, 'x-workspace-id': wsAId },
      payload: {
        contactId: contactAllowedId,
        channel: 'sms',
        body: 'Will fail enqueue',
        idempotencyKey: 'idem-sms-fail',
      },
    });
    expect(failRes.statusCode).toBe(500);
    expect(await creditLedger.getBalance(orgAId)).toBe(9);
    const rolledBack = messagingStore.receipts.find((r) => r.idempotencyKey === 'idem-sms-fail');
    expect(rolledBack).toBeDefined();
    expect(rolledBack?.status).toBe('FAILED');
    expect(rolledBack?.errorCode).toBe('OUTBOX_ENQUEUE_FAILED');
  });

  it('enforces atomic CAS state guard (409) and reverts SCHEDULED -> APPROVED if enqueueOutbox fails in SocialPostService', async () => {
    const {
      wsAId,
      orgAId,
      enqueueOutbox,
      socialStore,
      socialPostService,
    } = await buildSocialMessagingTestApp();

    const draft = await socialPostService.createDraft(
      wsAId,
      {
        caption: 'CAS test post',
        targets: [{ provider: 'meta_fb', integrationId: 'int-fb-1' }],
      },
      'user-1',
      orgAId
    );
    await socialPostService.submitForApproval(wsAId, draft.id);
    await socialPostService.approvePost(wsAId, draft.id, 'approver-1');

    // Simulate concurrent state change between findById and updateByIdIfState -> 409 Conflict
    const casSpy = vi.spyOn(socialStore, 'updateByIdIfState').mockResolvedValueOnce(null);
    await expect(
      socialPostService.schedulePost(
        wsAId,
        draft.id,
        { scheduledAt: '2027-01-02T10:00:00Z' },
        orgAId
      )
    ).rejects.toMatchObject({ statusCode: 409 });
    casSpy.mockRestore();

    // Simulate enqueueOutbox failure -> reverts state cleanly from SCHEDULED back to APPROVED
    enqueueOutbox.mockRejectedValueOnce(new Error('Outbox write failed'));
    await expect(
      socialPostService.schedulePost(
        wsAId,
        draft.id,
        { scheduledAt: '2027-01-02T10:00:00Z' },
        orgAId
      )
    ).rejects.toThrow(/Outbox write failed/);

    const reverted = await socialStore.findById(wsAId, draft.id);
    expect(reverted?.state).toBe('APPROVED');
  });

  it('falls back to smsgatewayhub_dlt secrets.dltEntityId when workspaceCompliance.dltEntityId is unset', async () => {
    const wsInId = new mongoose.Types.ObjectId().toHexString();
    const orgInId = new mongoose.Types.ObjectId().toHexString();
    const contactInId = new mongoose.Types.ObjectId().toHexString();

    const messagingStore = new InMemoryMessagingStore();
    messagingStore.seedWorkspaceConfig(wsInId, { country: 'IN' });
    messagingStore.seedContact(wsInId, {
      id: contactInId,
      phone: '+919876543210',
      country: 'IN',
      timezone: 'Asia/Kolkata',
      smsOptIn: true,
    });

    const integrationsService = new IntegrationsService({
      store: createSimpleInMemoryIntegrationStore(),
      vaultMasterKey: TEST_VAULT_KEY,
    });
    await integrationsService.createIntegration(wsInId, {
      provider: 'smsgatewayhub_dlt',
      authMode: 'byo_app_credentials',
      secrets: {
        apiKey: 'sgh-key-123',
        senderHeader: 'INTLVA',
        dltEntityId: '170199998888',
      },
    });

    const outboxEvents: Array<Record<string, unknown>> = [];
    const messagingService = new MessagingService({
      store: messagingStore,
      creditLedger: new CreditLedgerService(new InMemoryAtomicCreditStore({ [orgInId]: 0 })),
      integrationsService,
      enqueueOutbox: async (input) => {
        outboxEvents.push(input as unknown as Record<string, unknown>);
        return input;
      },
      now: () => new Date('2027-01-01T06:00:00Z'), // 11:30 IST (within 09-21 IST)
    });

    const res = await messagingService.sendDirectMessage({
      workspaceId: wsInId,
      organizationId: orgInId,
      rawInput: {
        contactId: contactInId,
        channel: 'sms',
        body: 'Your OTP is 4321',
        dltTemplateId: '1107160001',
      },
    });

    expect(res.httpStatus).toBe(202);
    expect(res.decision.allowed).toBe(true);
    expect(res.receipt.provider).toBe('smsgatewayhub_dlt');
    expect(res.receipt.byokBypass).toBe(true);
    expect((outboxEvents[0].payload as Record<string, unknown>).dltEntityId).toBe('170199998888');
  });
});
