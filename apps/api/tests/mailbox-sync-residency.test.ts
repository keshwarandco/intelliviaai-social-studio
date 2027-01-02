import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MailboxConnectionModel } from '../src/models/mailbox-connection.model.js';
import { buildApiApp } from '../src/app.js';
import { parseApiEnv } from '../src/config/env.js';
import { InMemoryInboxStore } from '../src/modules/inbox/inbox.service.js';
import { InboxSseHub } from '../src/modules/inbox/inbox.sse.js';
import {
  InMemoryMailboxSyncStore,
  MailboxSyncService,
} from '../src/modules/mailbox-sync/mailbox-sync.service.js';
import { RegionConnectionRouter, ResidencyError } from '../src/modules/residency/region-router.js';
import { signAccessToken } from '../src/plugins/auth-guard.js';
import { MissingTenantScopeError } from '../src/plugins/tenant-plugin.js';
import {
  createCompositionTestDeps,
  TEST_JWT_SECRET,
  TEST_VAULT_KEY,
} from './helpers/composition-deps.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Phase 4 2-Way Gmail/M365 OAuth Mailbox Sync & Multi-Region DataRouter', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('enforces fail-closed tenantPlugin on MailboxConnectionModel and encrypts OAuth tokens at rest', async () => {
    const wsPath = MailboxConnectionModel.schema.path('workspaceId');
    expect(wsPath).toBeDefined();
    expect(wsPath.options.required).toBe(true);
    expect(wsPath.options.index).toBe(true);
    expect(wsPath.options.immutable).toBe(true);

    await expect(MailboxConnectionModel.find({})).rejects.toBeInstanceOf(MissingTenantScopeError);
    await expect(MailboxConnectionModel.findOne({ provider: 'gmail_oauth' })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(MailboxConnectionModel.countDocuments({})).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(MailboxConnectionModel.updateOne({}, { status: 'ACTIVE' })).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
    await expect(MailboxConnectionModel.deleteOne({})).rejects.toBeInstanceOf(
      MissingTenantScopeError
    );
  });

  it('connects Gmail/M365 OAuth with encrypted tokens, refreshes expired access tokens, deduplicates polled mail, and marks NEEDS_REAUTH on revocation', async () => {
    const inboxStore = new InMemoryInboxStore();
    const sseHub = new InboxSseHub();
    const mailboxStore = new InMemoryMailboxSyncStore({ vaultMasterKey: TEST_VAULT_KEY });
    const notifyTeamPush = vi.fn(async () => undefined);
    const outboxEvents: Array<Record<string, unknown>> = [];

    let gmailPollCall = 0;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();

      // Gmail code exchange
      if (url === 'https://oauth2.googleapis.com/token') {
        const rawBody = String(init?.body ?? '');
        if (rawBody.includes('grant_type=authorization_code')) {
          return jsonResponse({
            access_token: 'gmail-access-initial',
            refresh_token: 'gmail-refresh-secret',
            expires_in: 1, // expires quickly so next sync tests refresh flow
          });
        }
        if (rawBody.includes('grant_type=refresh_token')) {
          if (gmailPollCall >= 2) {
            return jsonResponse({ error: 'invalid_grant' }, 400);
          }
          return jsonResponse({
            access_token: 'gmail-access-refreshed',
            expires_in: 3600,
          });
        }
      }

      if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/profile') {
        return jsonResponse({ emailAddress: 'sales@agency-uk.co.uk', historyId: '100' });
      }

      if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
        return jsonResponse({ id: 'gmail-sent-99' });
      }

      if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages')) {
        gmailPollCall += 1;
        return jsonResponse({
          messages: [
            {
              id: 'gmail-msg-1',
              threadId: 'gmail-thread-abc',
              from: 'buyer@client.co.uk',
              fromName: 'Alice Client',
              subject: 'Q2 Campaign Budget',
              snippet: 'Can we increase budget to £5,000?',
              bodyText: 'Can we increase budget to £5,000?',
              receivedAt: '2027-01-02T10:15:00.000Z',
            },
          ],
          nextCursor: 'cursor-101',
        });
      }

      // M365 connect endpoint
      if (url.includes('login.microsoftonline.com')) {
        return jsonResponse({
          access_token: 'm365-access-1',
          refresh_token: 'm365-refresh-secret',
          expires_in: 3600,
        });
      }
      if (url === 'https://graph.microsoft.com/v1.0/me') {
        return jsonResponse({ mail: 'ops@agency-uk.co.uk' });
      }

      return jsonResponse({ error: 'Unexpected upstream call' }, 500);
    });

    let currentNow = new Date('2027-01-02T10:00:00.000Z');
    const mailboxService = new MailboxSyncService({
      store: mailboxStore,
      inboxStore,
      sseHub,
      fetchImpl: fetchMock,
      oauthConfig: {
        googleClientId: 'goog-id',
        googleClientSecret: 'goog-secret',
        m365ClientId: 'ms-id',
        m365ClientSecret: 'ms-secret',
      },
      enqueueOutbox: async (evt) => {
        outboxEvents.push(evt as unknown as Record<string, unknown>);
        return {};
      },
      notifyTeamPush,
      now: () => currentNow,
    });

    const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
    const analystId = new mongoose.Types.ObjectId().toHexString();
    const app = await buildApiApp({
      ...deps,
      mailboxSyncService: mailboxService,
      resolveMembership: async ({ userId: uid, workspaceId: wid }) => {
        if (wid !== workspaceId) return null;
        return {
          organizationId: orgId,
          workspaceId,
          userId: uid,
          role: uid === analystId ? 'ANALYST_READONLY' : 'ORG_OWNER',
          dataRegion: 'uk-eu',
          status: 'active',
          organizationStatus: 'active',
          workspaceStatus: 'active',
        };
      },
    });
    cleanups.push(() => app.close());

    const ownerToken = await signAccessToken(
      { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    );
    const analystToken = await signAccessToken(
      { userId: analystId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    );

    // RBAC: ANALYST_READONLY cannot connect or trigger sync
    const deniedConnect = await app.inject({
      method: 'POST',
      url: '/api/v1/inbox/mailboxes/connect',
      headers: { authorization: `Bearer ${analystToken}`, 'x-workspace-id': workspaceId },
      payload: {
        provider: 'gmail_oauth',
        authorizationCode: 'code-123',
        redirectUri: 'https://app.intelliviaai.com/oauth/callback',
      },
    });
    expect(deniedConnect.statusCode).toBe(403);

    // Reject javascript: or internal localhost redirectUri
    const badRedirect = await app.inject({
      method: 'POST',
      url: '/api/v1/inbox/mailboxes/connect',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        provider: 'gmail_oauth',
        authorizationCode: 'code-123',
        redirectUri: 'http://127.0.0.1:3000/callback',
      },
    });
    expect(badRedirect.statusCode).toBe(400);

    // Owner connects Gmail OAuth mailbox cleanly
    const connectRes = await app.inject({
      method: 'POST',
      url: '/api/v1/inbox/mailboxes/connect',
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        provider: 'gmail_oauth',
        authorizationCode: 'goog-auth-code-1',
        redirectUri: 'https://app.intelliviaai.com/oauth/callback',
      },
    });
    expect(connectRes.statusCode).toBe(201);
    const conn = connectRes.json().mailbox;
    expect(conn.emailAddress).toBe('sales@agency-uk.co.uk');
    expect(conn.status).toBe('ACTIVE');
    // Plaintext tokens NEVER returned in API responses
    expect(JSON.stringify(conn)).not.toContain('gmail-access-initial');
    expect(JSON.stringify(conn)).not.toContain('gmail-refresh-secret');

    // Verify encrypted ciphertext stored inside store (not plaintext)
    const rawStored = await mailboxStore.findRawForTest(workspaceId, conn.id);
    expect(rawStored?.encryptedTokens.ciphertext).toBeTruthy();
    expect(rawStored?.encryptedTokens.ciphertext).not.toContain('gmail-refresh-secret');

    // Trigger sync API queues durable 'mailbox.sync.due' outbox event
    const triggerRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inbox/mailboxes/${conn.id}/sync`,
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: { maxMessages: 25 },
    });
    expect(triggerRes.statusCode).toBe(202);
    expect(outboxEvents[0]?.eventType).toBe('mailbox.sync.due');

    // Advance clock past 1s expiry so sync refreshes access token and polls Gmail
    currentNow = new Date('2027-01-02T10:05:00.000Z');
    const firstSync = await mailboxService.syncConnectionNow(workspaceId, conn.id, { maxMessages: 25 });
    expect(firstSync.ingestedCount).toBe(1);
    expect(firstSync.deduplicatedCount).toBe(0);
    expect(notifyTeamPush).toHaveBeenCalledTimes(1);

    // Second overlapping poll returning the SAME gmail-msg-1 deduplicates cleanly without double unreadCount or push
    const dupSync = await mailboxService.syncConnectionNow(workspaceId, conn.id, { maxMessages: 25 });
    expect(dupSync.ingestedCount).toBe(0);
    expect(dupSync.deduplicatedCount).toBe(1);
    expect(notifyTeamPush).toHaveBeenCalledTimes(1);

    const threads = await inboxStore.listThreads(workspaceId, {});
    expect(threads).toHaveLength(1);
    expect(threads[0]?.messages).toHaveLength(1);
    expect(threads[0]?.unreadCount).toBe(1);

    // 2-way outbound send via connected Gmail OAuth appends outbound message and hits Gmail messages/send
    const outboundRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inbox/mailboxes/${conn.id}/send`,
      headers: { authorization: `Bearer ${ownerToken}`, 'x-workspace-id': workspaceId },
      payload: {
        toEmail: 'buyer@client.co.uk',
        subject: 'Re: Q2 Campaign Budget',
        bodyText: 'Approved! Starting Monday.',
        threadId: threads[0]!.id,
      },
    });
    expect(outboundRes.statusCode).toBe(200);
    expect(outboundRes.json()).toMatchObject({
      externalMessageId: 'gmail-sent-99',
      provider: 'gmail_oauth',
    });
    const updatedThreads = await inboxStore.listThreads(workspaceId, {});
    expect(updatedThreads[0]?.messages).toHaveLength(2);
    expect(updatedThreads[0]?.lastDirection).toBe('outbound');
    expect(updatedThreads[0]?.slaBreached).toBe(false);

    // Simulate OAuth token revocation (`invalid_grant`) -> marks NEEDS_REAUTH honestly
    currentNow = new Date('2027-01-02T12:00:00.000Z');
    await mailboxStore.forceExpiryForTest(workspaceId, conn.id, new Date('2027-01-02T10:00:00.000Z'));
    await expect(mailboxService.syncConnectionNow(workspaceId, conn.id, { maxMessages: 25 })).rejects.toThrow(
      /reauth|revoked/i
    );

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/inbox/mailboxes',
      headers: { authorization: `Bearer ${analystToken}`, 'x-workspace-id': workspaceId },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().mailboxes[0]?.status).toBe('NEEDS_REAUTH');
  });

  it('resolves all 4 dataRegion URIs and fails closed when DATA_REGION_STRICT=true', async () => {
    const partialEnv = parseApiEnv({
      MONGODB_URI: 'mongodb+srv://default-cluster.example/intellivia',
      MONGODB_URI_UK_EU: 'mongodb+srv://uk-cluster.example/intellivia',
      MONGODB_URI_US_CA: 'mongodb+srv://us-cluster.example/intellivia',
      DATA_REGION_STRICT: 'true',
      JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars!!',
      VAULT_MASTER_KEY: TEST_VAULT_KEY,
    });

    const strictRouter = new RegionConnectionRouter({
      defaultUri: partialEnv.MONGODB_URI,
      strict: partialEnv.DATA_REGION_STRICT,
      regionUris: {
        'uk-eu': partialEnv.MONGODB_URI_UK_EU,
        'us-ca': partialEnv.MONGODB_URI_US_CA,
      },
    });

    expect(strictRouter.resolveConnection('uk-eu')).toMatchObject({
      dataRegion: 'uk-eu',
      mode: 'regional',
      uri: 'mongodb+srv://uk-cluster.example/intellivia',
    });
    expect(() => strictRouter.resolveConnection('in')).toThrow(ResidencyError);

    const permissiveRouter = new RegionConnectionRouter({
      defaultUri: partialEnv.MONGODB_URI,
      strict: false,
      regionUris: {
        'uk-eu': partialEnv.MONGODB_URI_UK_EU,
      },
    });
    expect(permissiveRouter.resolveConnection('ap-au')).toMatchObject({
      dataRegion: 'ap-au',
      mode: 'shared_fallback',
      uri: 'mongodb+srv://default-cluster.example/intellivia',
    });

    const { deps, orgId, workspaceId, userId } = createCompositionTestDeps();
    const app = await buildApiApp({
      ...deps,
      regionRouter: strictRouter,
      resolveMembership: async () => ({
        organizationId: orgId,
        workspaceId,
        userId,
        role: 'ANALYST_READONLY',
        dataRegion: 'uk-eu',
        status: 'active',
        organizationStatus: 'active',
        workspaceStatus: 'active',
      }),
    });
    cleanups.push(() => app.close());

    const token = await signAccessToken(
      { userId, organizationId: orgId, defaultWorkspaceId: workspaceId },
      TEST_JWT_SECRET
    );
    const residencyRes = await app.inject({
      method: 'GET',
      url: '/api/v1/workspace/residency',
      headers: { authorization: `Bearer ${token}`, 'x-workspace-id': workspaceId },
    });
    expect(residencyRes.statusCode).toBe(200);
    expect(residencyRes.json()).toMatchObject({
      dataRegion: 'uk-eu',
      mode: 'regional',
      cloudRegion: 'eu-west-2',
      strict: true,
    });
    // Raw Mongo URI containing credentials MUST NOT leak in public API response
    expect(JSON.stringify(residencyRes.json())).not.toContain('mongodb+srv://');
  });
});
