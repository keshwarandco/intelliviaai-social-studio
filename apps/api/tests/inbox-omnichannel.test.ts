import { createHmac } from 'node:crypto';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../src/app.js';
import { InboxThreadModel } from '../src/models/inbox-thread.model.js';
import { signAccessToken, type WorkspaceMembershipRecord } from '../src/plugins/auth-guard.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import {
  InMemoryInboxStore,
  InboxService,
  InboxSseHub,
  toPublicInboxThread,
} from '../src/modules/inbox/inbox.service.js';
import { createCompositionTestDeps, TEST_JWT_SECRET } from './helpers/composition-deps.js';
import { createInboxService } from '../src/config/server-wiring.js';
import type { BrandKitService } from '../src/modules/catalog/brand-kit.service.js';
import type { SubjectService } from '../src/modules/catalog/subject.service.js';
import type { UnifiedAIService } from '../src/modules/ai-studio/unified-ai.service.js';
import type { MessagingService } from '../src/modules/messaging/messaging.service.js';

const RESEND_SECRET = 'resend-inbound-secret-test-32bytes';
const META_SECRET = 'meta-webhook-app-secret-test-32b';

function signResendHex(rawBody: string, secret = RESEND_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

function signMetaHub(rawBody: string, secret = META_SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

async function buildInboxTestApp(options: {
  now?: () => Date;
  sendDirectMessage?: MessagingService['sendDirectMessage'];
  generatePostVariations?: UnifiedAIService['generatePostVariations'];
  getBrandKit?: BrandKitService['getBrandKit'];
  getSubject?: SubjectService['getSubject'];
  notifyTeamPush?: (event: { workspaceId: string; threadId: string; channel: string }) => Promise<void>;
  dispatchSocialReply?: (input: {
    workspaceId: string;
    channel: string;
    externalThreadKey: string;
    body: string;
  }) => Promise<{ externalMessageId: string }>;
  resendWebhookSecret?: string;
  metaWebhookSecret?: string;
} = {}) {
  const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
  const orgBId = new mongoose.Types.ObjectId().toHexString();
  const workspaceBId = new mongoose.Types.ObjectId().toHexString();
  const creatorUserId = new mongoose.Types.ObjectId().toHexString();
  const agentUserId = new mongoose.Types.ObjectId().toHexString();
  const analystUserId = new mongoose.Types.ObjectId().toHexString();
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
      `${orgBUserId}:${workspaceBId}`,
      {
        organizationId: orgBId,
        workspaceId: workspaceBId,
        userId: orgBUserId,
        role: 'INBOX_AGENT',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      },
    ],
  ]);

  const store = new InMemoryInboxStore();
  store.seedIntegrationAccount({
    accountExternalId: 'ig-page-ws-a',
    channel: 'ig_dm',
    workspaceId,
    organizationId: orgId,
  });
  store.seedIntegrationAccount({
    accountExternalId: 'ig-page-ws-b',
    channel: 'ig_dm',
    workspaceId: workspaceBId,
    organizationId: orgBId,
  });

  const sseHub = new InboxSseHub();
  const mockSendDirect =
    options.sendDirectMessage ??
    vi.fn(async () => ({
      httpStatus: 202 as const,
      receipt: {
        id: new mongoose.Types.ObjectId().toHexString(),
        workspaceId,
        organizationId: orgId,
        contactId: 'contact-1',
        channel: 'email' as const,
        provider: 'resend_email',
        idempotencyKey: 'idem-1',
        status: 'QUEUED' as const,
        byokBypass: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      decision: { allowed: true },
    }));

  const mockGenerateCopy =
    options.generatePostVariations ??
    vi.fn(async (input) => ({
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      subjectId: input.subject?.id,
      channel: input.channel,
      locale: 'en-GB',
      provider: 'openai' as const,
      model: 'gpt-4o-mini',
      isByok: true,
      isAiGenerated: true as const,
      costCredits: 0,
      idempotencyKey: 'ai-draft-1',
      claimAudit: {
        passed: true,
        violations: [],
        matchedFacts: input.subject?.complianceFacts ?? [],
        unmatchedFacts: [],
        disclaimerAppended: true,
        outputWithDisclaimer:
          'Hi! Our Studio Pro plan is £99/mo with 24/7 support.\n\nDisclaimer: Terms apply.',
      },
      variations: [
        {
          headline: 'Support Reply',
          body: 'Hi! Our Studio Pro plan is £99/mo with 24/7 support.',
          cta: 'Reply if you have questions',
          hashtags: [],
          outputWithDisclaimer:
            'Hi! Our Studio Pro plan is £99/mo with 24/7 support.\n\nDisclaimer: Terms apply.',
          isAiGenerated: true as const,
          claimAudit: {
            passed: true,
            violations: [],
            matchedFacts: input.subject?.complianceFacts ?? [],
            unmatchedFacts: [],
            disclaimerAppended: true,
            outputWithDisclaimer:
              'Hi! Our Studio Pro plan is £99/mo with 24/7 support.\n\nDisclaimer: Terms apply.',
          },
        },
      ],
      attempts: [{ provider: 'openai' as const, ok: true }],
    }));

  const inboxService = new InboxService({
    store,
    sseHub,
    messagingService: { sendDirectMessage: mockSendDirect } as unknown as MessagingService,
    unifiedAIService: { generatePostVariations: mockGenerateCopy } as unknown as UnifiedAIService,
    brandKitService: {
      getBrandKit:
        options.getBrandKit ??
        vi.fn(async () => ({
          id: 'bk-1',
          workspaceId,
          brandName: 'Intellivia Studio',
          primaryColor: '#0F172A',
          watermarkEnabled: false,
          defaultAspectRatios: ['1:1' as const],
          tone: 'authoritative' as const,
          targetAudiences: ['Agencies'],
          valuePropositions: ['Omnichannel automation'],
          proofPoints: ['24/7 SLA'],
          ctaStyles: ['Book demo'],
          prohibitedClaims: ['guaranteed viral'],
          mandatoryDisclaimers: ['Terms apply.'],
          aiDisclosureEnabled: true,
          primaryLanguage: 'en-GB',
          spellingVariant: 'en-GB' as const,
          currency: 'GBP' as const,
          contentPillars: [],
          suggestedSequences: [],
          posterArchetypes: [],
          funnelTemplates: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })),
    } as unknown as BrandKitService,
    subjectService: {
      getSubject:
        options.getSubject ??
        vi.fn(async (_wsId, subjectId) => ({
          id: subjectId,
          workspaceId,
          subjectType: 'saas_plan' as const,
          title: 'Studio Pro Plan',
          description: 'All-in-one marketing suite',
          mediaAssets: [],
          attributes: {},
          complianceFacts: ['£99/mo', '24/7 support'],
          status: 'active' as const,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })),
    } as unknown as SubjectService,
    notifyTeamPush: options.notifyTeamPush,
    dispatchSocialReply: options.dispatchSocialReply,
    resendWebhookSecret:
      'resendWebhookSecret' in options ? options.resendWebhookSecret : RESEND_SECRET,
    metaWebhookSecret: 'metaWebhookSecret' in options ? options.metaWebhookSecret : META_SECRET,
    now: options.now,
    slaMinutes: 15,
  });

  const app = await buildApiApp({
    ...deps,
    resolveMembership: async ({ userId: uId, workspaceId: wId }) =>
      memberships.get(`${uId}:${wId}`) ?? null,
    inboxService,
  });

  const tokens = {
    owner: await signAccessToken({ userId, organizationId: orgId, defaultWorkspaceId: workspaceId }, TEST_JWT_SECRET),
    creator: await signAccessToken(
      { userId: creatorUserId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    ),
    agent: await signAccessToken(
      { userId: agentUserId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    ),
    analyst: await signAccessToken(
      { userId: analystUserId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    ),
    orgB: await signAccessToken(
      { userId: orgBUserId, organizationId: orgBId, defaultWorkspaceId: workspaceBId },
      TEST_JWT_SECRET
    ),
  };

  return {
    app,
    store,
    sseHub,
    inboxService,
    orgId,
    workspaceId,
    orgBId,
    workspaceBId,
    tokens,
    mocks: {
      sendDirectMessage: mockSendDirect,
      generatePostVariations: mockGenerateCopy,
    },
  };
}

describe('Phase 3 Unified Omnichannel Inbox', () => {
  const appsToClose: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (appsToClose.length > 0) {
      const close = appsToClose.pop();
      if (close) await close();
    }
  });

  it('enforces tenantPlugin fail-closed scoping on InboxThreadModel', async () => {
    await expect(InboxThreadModel.find({}).exec()).rejects.toThrow(MissingTenantScopeError);
    await expect(InboxThreadModel.findOne({ replyToken: 'abc' }).exec()).rejects.toThrow(
      MissingTenantScopeError
    );
    await expect(
      InboxThreadModel.aggregate([{ $match: { status: 'OPEN' } }]).exec()
    ).rejects.toThrow(MissingTenantScopeError);
  });

  it('verifies HMAC signatures on inbound email webhooks and routes strictly via reply+<token> without trusting payload workspaceId', async () => {
    const ctx = await buildInboxTestApp();
    appsToClose.push(() => ctx.app.close());

    const threadA = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      contactId: 'contact-1',
      contactEmail: 'alice@customer.test',
      channel: 'email',
      externalThreadKey: 'email:alice@customer.test',
      subject: 'Pricing question',
      lastMessageAt: new Date(),
      lastDirection: 'outbound',
      unreadCount: 0,
    });

    const payload = {
      to: `reply+${threadA.replyToken}@inbound.intelliviaai.com`,
      from: 'alice@customer.test',
      fromName: 'Alice',
      subject: 'Re: Pricing question',
      textBody: 'Can you share invoice details?',
      // Hostile attempt to hijack into workspaceB
      workspaceId: ctx.workspaceBId,
    };
    const rawBody = JSON.stringify(payload);

    // Invalid signature rejected 401
    const badSigRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/inbound-email',
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': 'sha256=' + '0'.repeat(64),
      },
      payload: rawBody,
    });
    expect(badSigRes.statusCode).toBe(401);

    // Valid signature routes strictly to workspaceA via replyToken
    const okRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/inbound-email',
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': signResendHex(rawBody),
      },
      payload: rawBody,
    });
    expect(okRes.statusCode, okRes.body).toBe(200);
    expect(okRes.json().workspaceId).toBe(ctx.workspaceId);

    const listB = await ctx.store.listThreads(ctx.workspaceBId);
    expect(listB).toHaveLength(0);

    const updatedA = await ctx.store.findThreadById(ctx.workspaceId, threadA.id);
    expect(updatedA?.messages).toHaveLength(1);
    expect(updatedA?.messages[0]?.body).toBe('Can you share invoice details?');
    expect(updatedA?.unreadCount).toBe(1);
  });

  it('fails closed (503) when webhook secret is unconfigured and rejects unknown reply tokens (404)', async () => {
    const unconfigured = await buildInboxTestApp({ resendWebhookSecret: '' });
    appsToClose.push(() => unconfigured.app.close());

    const body = JSON.stringify({
      to: 'reply+deadbeefdeadbeefdeadbeef@inbound.intelliviaai.com',
      from: 'alice@customer.test',
      textBody: 'Hello',
    });
    const res503 = await unconfigured.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/inbound-email',
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': signResendHex(body),
      },
      payload: body,
    });
    expect(res503.statusCode).toBe(503);

    const configured = await buildInboxTestApp();
    appsToClose.push(() => configured.app.close());
    const res404 = await configured.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/inbound-email',
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': signResendHex(body),
      },
      payload: body,
    });
    expect(res404.statusCode).toBe(404);
  });

  it('isolates private internal notes from external dispatch, AI prompt context, and customer-facing serialization', async () => {
    const ctx = await buildInboxTestApp();
    appsToClose.push(() => ctx.app.close());

    const thread = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      contactId: 'contact-1',
      contactEmail: 'vip@customer.test',
      channel: 'email',
      externalThreadKey: 'email:vip@customer.test',
      subject: 'Enterprise discount',
      lastMessageAt: new Date(),
      lastDirection: 'inbound',
      unreadCount: 1,
      slaDueAt: new Date(Date.now() + 15 * 60_000),
      messages: [
        {
          id: 'm-1',
          direction: 'inbound',
          channel: 'email',
          body: 'Do you offer annual billing?',
          mediaUrls: [],
          isInternal: false,
          isAiGenerated: false,
          mentionedUserIds: [],
          deliveryStatus: 'RECEIVED',
          createdAt: new Date(),
        },
      ],
    });

    // Reject isInternal: false on /notes
    const invalidNote = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/inbox/threads/${thread.id}/notes`,
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: { body: 'Leak attempt', isInternal: false },
    });
    expect(invalidNote.statusCode).toBe(400);

    // Add valid internal note
    const noteRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/inbox/threads/${thread.id}/notes`,
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        body: 'SECRET INTERNAL NOTE: customer churn risk, offer 15% max',
        isInternal: true,
        mentionedUserIds: ['mgr-1'],
      },
    });
    expect(noteRes.statusCode).toBe(201);
    expect(noteRes.json().note.isInternal).toBe(true);
    expect(ctx.mocks.sendDirectMessage).not.toHaveBeenCalled();

    // Public/customer-facing view strips internal notes
    const stored = await ctx.store.findThreadById(ctx.workspaceId, thread.id);
    const customerSafe = toPublicInboxThread(stored!, { includeInternal: false });
    expect(customerSafe.messages).toHaveLength(1);
    expect(JSON.stringify(customerSafe)).not.toContain('SECRET INTERNAL NOTE');

    // AI draft prompt excludes internal notes
    const draftRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/inbox/threads/${thread.id}/ai-draft`,
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: { subjectId: 'subj-1' },
    });
    expect(draftRes.statusCode).toBe(200);
    const draftJson = draftRes.json();
    expect(draftJson.isAiGenerated).toBe(true);
    expect(draftJson.brandGrounded).toBe(true);
    expect(draftJson.subjectId).toBe('subj-1');
    const aiCallArg = (ctx.mocks.generatePostVariations as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(aiCallArg.prompt).not.toContain('SECRET INTERNAL NOTE');
    expect(aiCallArg.brandKit?.brandName).toBe('Intellivia Studio');
    expect(aiCallArg.subject?.title).toBe('Studio Pro Plan');
  });

  it('flags SLA breaches when inbound threads exceed slaDueAt and clears them on outbound reply', async () => {
    let clock = new Date('2027-01-02T10:00:00.000Z');
    const ctx = await buildInboxTestApp({ now: () => clock });
    appsToClose.push(() => ctx.app.close());

    const socialPayload = JSON.stringify({
      channel: 'ig_dm',
      accountExternalId: 'ig-page-ws-a',
      externalThreadKey: 'ig_user_99',
      senderName: 'Sam',
      body: 'Is this in stock?',
      externalMessageId: 'ig-msg-1',
    });

    const hookRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/social',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signMetaHub(socialPayload),
      },
      payload: socialPayload,
    });
    expect(hookRes.statusCode, hookRes.body).toBe(200);
    const threadId = hookRes.json().thread.id as string;

    // Before SLA expiry -> slaBreached is false
    const beforeList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/inbox/threads?slaBreached=true',
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(beforeList.statusCode).toBe(200);
    expect(beforeList.json().threads).toHaveLength(0);

    // Advance 20 minutes -> SLA breached!
    clock = new Date('2027-01-02T10:20:00.000Z');
    const breachedList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/inbox/threads?slaBreached=true',
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(breachedList.statusCode).toBe(200);
    expect(breachedList.json().threads).toHaveLength(1);
    expect(breachedList.json().threads[0].slaBreached).toBe(true);

    // Outbound reply via email/WA or social dispatcher clears SLA breach
    const emailThread = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      contactId: 'contact-1',
      contactEmail: 'bob@customer.test',
      channel: 'email',
      externalThreadKey: 'email:bob@customer.test',
      subject: 'Order help',
      lastMessageAt: new Date('2027-01-02T10:00:00.000Z'),
      lastDirection: 'inbound',
      unreadCount: 1,
      slaDueAt: new Date('2027-01-02T10:15:00.000Z'),
    });

    const replyRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/inbox/threads/${emailThread.id}/reply`,
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: {
        body: 'We have shipped your order!',
        isAiGenerated: true,
      },
    });
    expect(replyRes.statusCode).toBe(200);
    expect(replyRes.json().thread.slaBreached).toBe(false);
    expect(replyRes.json().message.isAiGenerated).toBe(true);
    expect(ctx.mocks.sendDirectMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: ctx.workspaceId,
        rawInput: expect.objectContaining({
          contactId: 'contact-1',
          channel: 'email',
          replyToToken: emailThread.replyToken,
        }),
      })
    );
    expect(threadId).toBeTruthy();
  });

  it('propagates real outbound failures without simulated_success fakes', async () => {
    const ctx = await buildInboxTestApp({
      sendDirectMessage: vi.fn(async () => ({
        httpStatus: 422 as const,
        receipt: {
          id: 'rcpt-fail',
          workspaceId: 'ws',
          organizationId: 'org',
          contactId: 'contact-1',
          channel: 'whatsapp' as const,
          provider: 'meta_whatsapp_cloud',
          idempotencyKey: 'k1',
          status: 'FAILED' as const,
          errorCode: 'UNSUBSCRIBED',
          errorMessage: 'Contact opted out of WhatsApp',
          byokBypass: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        decision: {
          allowed: false,
          code: 'UNSUBSCRIBED',
          reason: 'Contact opted out of WhatsApp',
        },
      })),
    });
    appsToClose.push(() => ctx.app.close());

    const waThread = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      contactId: 'contact-1',
      contactPhone: '+447700900001',
      channel: 'whatsapp',
      externalThreadKey: 'wa:+447700900001',
      lastMessageAt: new Date(),
      lastDirection: 'inbound',
      unreadCount: 1,
    });

    const failReply = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/inbox/threads/${waThread.id}/reply`,
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: { body: 'Hello again' },
    });
    expect(failReply.statusCode).toBe(422);
    expect(failReply.json().code).toBe('UNSUBSCRIBED');

    // Also social reply fails closed with 503 if no dispatcher/integration exists
    const igThread = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      channel: 'ig_dm',
      externalThreadKey: 'ig:user-2',
      lastMessageAt: new Date(),
      lastDirection: 'inbound',
      unreadCount: 1,
    });
    const igFail = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/inbox/threads/${igThread.id}/reply`,
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: { body: 'Social reply' },
    });
    expect(igFail.statusCode).toBe(503);
  });

  it('streams tenant-isolated SSE headers and events on GET /api/v1/inbox/stream and cleans up on close', async () => {
    const ctx = await buildInboxTestApp();
    appsToClose.push(() => ctx.app.close());

    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const abortA = new AbortController();

    const response = await fetch(`${address}/api/v1/inbox/stream`, {
      headers: {
        origin: 'https://app.intelliviaai.com',
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
      signal: abortA.signal,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toContain('no-cache');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.intelliviaai.com');
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    expect(response.headers.get('vary')).toBe('Origin');

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const firstChunk = await reader.read();
    expect(decoder.decode(firstChunk.value)).toContain('event: connected');

    // Publish to Workspace B -> Workspace A stream must NOT receive it
    ctx.sseHub.publish(ctx.workspaceBId, 'thread.updated', { threadId: 'b-thread' });
    // Publish to Workspace A -> Workspace A stream receives it
    ctx.sseHub.publish(ctx.workspaceId, 'thread.updated', { threadId: 'a-thread' });

    const secondChunk = await reader.read();
    const text = decoder.decode(secondChunk.value);
    expect(text).toContain('a-thread');
    expect(text).not.toContain('b-thread');

    abortA.abort();
    await reader.cancel().catch(() => undefined);
    // Allow close event to propagate
    await new Promise((r) => setTimeout(r, 30));
    expect(ctx.sseHub.subscriberCount(ctx.workspaceId)).toBe(0);
  });

  it('verifies Svix signatures with ±300s replay protection and propagates honest expo_push alert statuses', async () => {
    const fixedNow = new Date('2027-01-02T12:00:00.000Z');
    const nowEpoch = Math.floor(fixedNow.getTime() / 1000);
    const pushSpy = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Expo gateway unreachable'));
    const ctx = await buildInboxTestApp({
      resendWebhookSecret: 'whsec_' + Buffer.from('svix-test-secret-32-bytes-key!!').toString('base64'),
      notifyTeamPush: pushSpy,
      now: () => fixedNow,
    });
    appsToClose.push(() => ctx.app.close());

    const thread = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      contactEmail: 'svix@customer.test',
      channel: 'email',
      externalThreadKey: 'email:svix@customer.test',
      lastMessageAt: fixedNow,
      lastDirection: 'outbound',
      unreadCount: 0,
    });

    const signSvix = (svixId: string, svixTs: string, rawBody: string) =>
      createHmac('sha256', Buffer.from('svix-test-secret-32-bytes-key!!', 'utf8'))
        .update(`${svixId}.${svixTs}.${rawBody}`, 'utf8')
        .digest('base64');

    const body1 = JSON.stringify({
      to: `reply+${thread.replyToken}@inbound.intelliviaai.com`,
      from: 'svix@customer.test',
      textBody: 'Svix signed reply 1',
      messageId: 'svix-msg-1',
    });
    const freshTs = String(nowEpoch - 120);
    const okSvix = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/inbound-email',
      headers: {
        'content-type': 'application/json',
        'svix-id': 'msg_1',
        'svix-timestamp': freshTs,
        'svix-signature': `v1,${signSvix('msg_1', freshTs, body1)}`,
      },
      payload: body1,
    });
    expect(okSvix.statusCode).toBe(200);
    expect(okSvix.json().pushAlertStatus).toBe('sent');

    // Stale (> 300s) and far-future (> 300s) Svix timestamps rejected 401
    for (const badTs of [String(nowEpoch - 301), String(nowEpoch + 301)]) {
      const replayRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/inbox/webhooks/inbound-email',
        headers: {
          'content-type': 'application/json',
          'svix-id': 'msg_replay',
          'svix-timestamp': badTs,
          'svix-signature': `v1,${signSvix('msg_replay', badTs, body1)}`,
        },
        payload: body1,
      });
      expect(replayRes.statusCode).toBe(401);
    }

    // Second distinct message where push fails -> reports 'failed', never faked as 'sent'
    const body2 = JSON.stringify({
      to: `reply+${thread.replyToken}@inbound.intelliviaai.com`,
      from: 'svix@customer.test',
      textBody: 'Svix signed reply 2',
      messageId: 'svix-msg-2',
    });
    const failedPushRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/inbound-email',
      headers: {
        'content-type': 'application/json',
        'svix-id': 'msg_2',
        'svix-timestamp': freshTs,
        'svix-signature': `v1,${signSvix('msg_2', freshTs, body2)}`,
      },
      payload: body2,
    });
    expect(failedPushRes.statusCode).toBe(200);
    expect(failedPushRes.json().pushAlertStatus).toBe('failed');
  });

  it('filters slaBreached before applying limit and deduplicates webhook retries on externalMessageId', async () => {
    const fixedNow = new Date('2027-01-02T12:00:00.000Z');
    const pushSpy = vi.fn().mockResolvedValue(undefined);
    const ctx = await buildInboxTestApp({ now: () => fixedNow, notifyTeamPush: pushSpy });
    appsToClose.push(() => ctx.app.close());

    // Seed 1 older SLA-breached thread and 5 newer non-breached threads
    const breached = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      channel: 'email',
      externalThreadKey: 'email:old-breached@test',
      lastMessageAt: new Date('2027-01-02T10:00:00.000Z'),
      lastDirection: 'inbound',
      slaDueAt: new Date('2027-01-02T10:15:00.000Z'),
      unreadCount: 1,
    });
    for (let i = 0; i < 5; i += 1) {
      await ctx.store.createThread({
        workspaceId: ctx.workspaceId,
        organizationId: ctx.orgId,
        channel: 'email',
        externalThreadKey: `email:recent-${i}@test`,
        lastMessageAt: new Date(fixedNow.getTime() - i * 1000),
        lastDirection: 'outbound',
        unreadCount: 0,
      });
    }

    const slaRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/inbox/threads?slaBreached=true&limit=2',
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(slaRes.statusCode).toBe(200);
    expect(slaRes.json().threads).toHaveLength(1);
    expect(slaRes.json().threads[0].id).toBe(breached.id);

    // Retry idempotency on inbound email webhook with duplicate messageId
    const emailBody = JSON.stringify({
      to: `reply+${breached.replyToken}@inbound.intelliviaai.com`,
      from: 'old-breached@customer.test',
      textBody: 'Retry test message',
      messageId: 'dup-email-1',
    });
    const emailSig = signResendHex(emailBody);
    const firstEmail = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/inbound-email',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': emailSig },
      payload: emailBody,
    });
    const retryEmail = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/inbound-email',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': emailSig },
      payload: emailBody,
    });
    expect(firstEmail.statusCode).toBe(200);
    expect(retryEmail.statusCode).toBe(200);
    expect(retryEmail.json().deduplicated).toBe(true);
    expect(retryEmail.json().thread.messages).toHaveLength(1);
    expect(retryEmail.json().thread.unreadCount).toBe(2);
    expect(pushSpy).toHaveBeenCalledTimes(1);

    // Retry idempotency on social webhook with duplicate externalMessageId
    const socialBody = JSON.stringify({
      channel: 'ig_dm',
      accountExternalId: 'ig-page-ws-a',
      externalThreadKey: 'ig-dedup-thread',
      body: 'Social retry body',
      externalMessageId: 'dup-social-1',
    });
    const socialSig = signMetaHub(socialBody);
    const firstSocial = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/social',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': socialSig },
      payload: socialBody,
    });
    const retrySocial = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/social',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': socialSig },
      payload: socialBody,
    });
    expect(firstSocial.statusCode).toBe(200);
    expect(retrySocial.statusCode).toBe(200);
    expect(retrySocial.json().deduplicated).toBe(true);
    expect(retrySocial.json().thread.messages).toHaveLength(1);
    expect(retrySocial.json().thread.unreadCount).toBe(1);
    expect(pushSpy).toHaveBeenCalledTimes(2);

    // Concurrent first-message thread creation race (E11000 recovery)
    const raceThread = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      channel: 'ig_dm',
      externalThreadKey: 'ig-race-thread',
      lastMessageAt: fixedNow,
      lastDirection: 'inbound',
      unreadCount: 1,
      messages: [],
    });
    const findSpy = vi.spyOn(ctx.store, 'findThreadByExternalKey');
    findSpy.mockResolvedValueOnce(null); // first check misses due to concurrent insert
    const createSpy = vi.spyOn(ctx.store, 'createThread');
    createSpy.mockRejectedValueOnce(Object.assign(new Error('E11000 duplicate key'), { code: 11000 }));
    findSpy.mockResolvedValueOnce(raceThread); // re-read finds winning thread

    const raceBody = JSON.stringify({
      channel: 'ig_dm',
      accountExternalId: 'ig-page-ws-a',
      externalThreadKey: 'ig-race-thread',
      body: 'Concurrent arrival',
      externalMessageId: 'race-msg-1',
    });
    const raceRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/social',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaHub(raceBody) },
      payload: raceBody,
    });
    expect(raceRes.statusCode).toBe(200);
    expect(raceRes.json().thread.id).toBe(raceThread.id);
    expect(raceRes.json().thread.unreadCount).toBe(2);
    expect(raceRes.json().thread.messages).toHaveLength(1);
  });

  it('routes social_comment replies in createInboxService to comment-reply endpoints instead of /me/messages', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ id: 'comment_reply_1' }), { status: 200 }));
    const wired = createInboxService({
      rawEnv: {},
      integrationsService: {
        resolveProviderCredentials: vi.fn(async () => ({
          integrationId: 'int-1',
          provider: 'meta' as const,
          authMode: 'oauth_managed' as const,
          isByok: false,
          secrets: { accessToken: 'meta-token-123' },
        })),
      },
      messagingService: { sendDirectMessage: vi.fn() },
      unifiedAIService: { generatePostVariations: vi.fn() },
      brandKitService: { getBrandKit: vi.fn() },
      subjectService: { getSubject: vi.fn() },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const memStore = new InMemoryInboxStore();
    Object.assign(wired, { store: memStore });

    const wsId = new mongoose.Types.ObjectId().toHexString();
    const orgId = new mongoose.Types.ObjectId().toHexString();

    const fbCommentThread = await memStore.createThread({
      workspaceId: wsId,
      organizationId: orgId,
      channel: 'social_comment',
      externalThreadKey: 'fb_post_123_comment_456',
      lastMessageAt: new Date(),
      lastDirection: 'inbound',
      unreadCount: 1,
    });
    await wired.replyToThread({
      workspaceId: wsId,
      organizationId: orgId,
      threadId: fbCommentThread.id,
      actorUserId: 'agent-1',
      rawInput: { body: 'Thanks for commenting!' },
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://graph.facebook.com/v21.0/fb_post_123_comment_456/comments',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ message: 'Thanks for commenting!' }),
      })
    );

    const igCommentThread = await memStore.createThread({
      workspaceId: wsId,
      organizationId: orgId,
      channel: 'social_comment',
      externalThreadKey: 'ig_comment:1789001',
      lastMessageAt: new Date(),
      lastDirection: 'inbound',
      unreadCount: 1,
    });
    await wired.replyToThread({
      workspaceId: wsId,
      organizationId: orgId,
      threadId: igCommentThread.id,
      actorUserId: 'agent-1',
      rawInput: { body: 'IG reply!' },
    });
    expect(fetchSpy).toHaveBeenLastCalledWith(
      'https://graph.facebook.com/v21.0/1789001/replies',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ message: 'IG reply!' }),
      })
    );

    const badCommentThread = await memStore.createThread({
      workspaceId: wsId,
      organizationId: orgId,
      channel: 'social_comment',
      externalThreadKey: '../evil/path',
      lastMessageAt: new Date(),
      lastDirection: 'inbound',
      unreadCount: 1,
    });
    await expect(
      wired.replyToThread({
        workspaceId: wsId,
        organizationId: orgId,
        threadId: badCommentThread.id,
        actorUserId: 'agent-1',
        rawInput: { body: 'Traversal' },
      })
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('enforces RBAC: CREATOR denied inbox:reply/read, ANALYST_READONLY read-only, INBOX_AGENT allowed, cross-tenant blocked', async () => {
    const ctx = await buildInboxTestApp();
    appsToClose.push(() => ctx.app.close());

    const thread = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      contactId: 'contact-1',
      contactEmail: 'rbac@customer.test',
      channel: 'email',
      externalThreadKey: 'email:rbac@customer.test',
      lastMessageAt: new Date(),
      lastDirection: 'inbound',
      unreadCount: 1,
    });

    // CREATOR denied inbox:reply and inbox:read
    const creatorReply = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/inbox/threads/${thread.id}/reply`,
      headers: {
        authorization: `Bearer ${ctx.tokens.creator}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: { body: 'Creator reply attempt' },
    });
    expect(creatorReply.statusCode).toBe(403);

    const creatorList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/inbox/threads',
      headers: {
        authorization: `Bearer ${ctx.tokens.creator}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(creatorList.statusCode).toBe(403);

    // ANALYST_READONLY can read, cannot reply
    const analystList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/inbox/threads',
      headers: {
        authorization: `Bearer ${ctx.tokens.analyst}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(analystList.statusCode).toBe(200);

    const analystReply = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/inbox/threads/${thread.id}/reply`,
      headers: {
        authorization: `Bearer ${ctx.tokens.analyst}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: { body: 'Analyst reply attempt' },
    });
    expect(analystReply.statusCode).toBe(403);

    // INBOX_AGENT allowed read & reply
    const agentGet = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/inbox/threads/${thread.id}`,
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
    });
    expect(agentGet.statusCode).toBe(200);

    const agentReply = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/inbox/threads/${thread.id}/reply`,
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
      payload: { body: 'Agent reply ok' },
    });
    expect(agentReply.statusCode).toBe(200);

    // Cross-tenant access blocked (orgB agent requesting workspaceA thread)
    const crossTenantRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/inbox/threads/${thread.id}`,
      headers: {
        authorization: `Bearer ${ctx.tokens.orgB}`,
        'x-workspace-id': ctx.workspaceBId,
      },
    });
    expect(crossTenantRes.statusCode).toBe(404);
  });

  it('closes hijacked SSE sockets via preClose hook before app.close() waits on open streams', async () => {
    const ctx = await buildInboxTestApp();
    const closeSpy = vi.spyOn(ctx.inboxService, 'closeSseHub');
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });

    const abortController = new AbortController();
    const response = await fetch(`${address}/api/v1/inbox/stream`, {
      headers: {
        authorization: `Bearer ${ctx.tokens.agent}`,
        'x-workspace-id': ctx.workspaceId,
      },
      signal: abortController.signal,
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    await reader.read();
    expect(ctx.sseHub.subscriberCount(ctx.workspaceId)).toBe(1);

    // Call app.close() while client has NOT aborted — preClose must close SSE sockets cleanly
    const closeWithTimeout = Promise.race([
      ctx.app.close().then(() => 'closed'),
      new Promise<string>((resolve) => setTimeout(() => resolve('timed_out'), 1500)),
    ]);
    const outcome = await closeWithTimeout;
    expect(outcome).toBe('closed');
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(ctx.sseHub.subscriberCount(ctx.workspaceId)).toBe(0);
    abortController.abort();
  });

  it('truncates HTML-stripped inbound email body to 100000 chars so huge HTML emails never fail Mongoose validation', async () => {
    const ctx = await buildInboxTestApp();
    appsToClose.push(() => ctx.app.close());

    const thread = await ctx.store.createThread({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.orgId,
      contactId: 'contact-1',
      contactEmail: 'longhtml@customer.test',
      channel: 'email',
      externalThreadKey: 'email:longhtml@customer.test',
      subject: 'Long HTML',
      lastMessageAt: new Date(),
      lastDirection: 'outbound',
      unreadCount: 0,
    });

    const hugeText = 'a'.repeat(140_000);
    const rawBody = JSON.stringify({
      to: `reply+${thread.replyToken}@inbound.intelliviaai.com`,
      from: 'longhtml@customer.test',
      subject: 'Re: Long HTML',
      htmlBody: `<p>${hugeText}</p>`,
    });

    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/inbox/webhooks/inbound-email',
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': signResendHex(rawBody),
      },
      payload: rawBody,
    });

    expect(res.statusCode, res.body).toBe(200);
    const updated = await ctx.store.findThreadById(ctx.workspaceId, thread.id);
    expect(updated?.messages[0]?.body.length).toBe(100_000);
  });
});
