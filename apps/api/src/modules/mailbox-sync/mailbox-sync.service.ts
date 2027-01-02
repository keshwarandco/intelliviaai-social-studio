import { randomUUID } from 'node:crypto';
import {
  MailboxConnectSchema,
  MailboxSyncTriggerSchema,
} from '@intellivia/shared';
import {
  enqueueOutboxEvent,
  type EnqueueOutboxEventInput,
} from '../../models/outbox-event.model.js';
import { toPublicInboxThread, type TeamInboxPushAlert } from '../inbox/inbox.helpers.js';
import { InboxSseHub } from '../inbox/inbox.sse.js';
import type { InboxStore } from '../inbox/inbox.store.js';
import { InMemoryMailboxSyncStore } from './mailbox-sync.memory-store.js';
import { ingestInboundMailboxMessage } from './mailbox-sync.ingest.js';
import { createMailboxProviderAdapter } from './mailbox-sync.providers.js';
import { MongoMailboxSyncStore } from './mailbox-sync.store.js';
import {
  MailboxSendInputSchema,
  MailboxSyncError,
  toPublicMailboxConnection,
  type MailboxConnectionStore,
  type MailboxOAuthConfig,
  type MailboxProviderAdapter,
  type MailboxSyncSummary,
  type PublicMailboxConnection,
  type StoredMailboxConnection,
} from './mailbox-sync.types.js';

export { InMemoryMailboxSyncStore, MailboxSyncError, MongoMailboxSyncStore };
export type {
  MailboxConnectionStore,
  MailboxOAuthConfig,
  MailboxSyncSummary,
  PublicMailboxConnection,
};

export interface MailboxSyncServiceOptions {
  store: MailboxConnectionStore;
  inboxStore: InboxStore;
  sseHub?: InboxSseHub;
  oauthConfig?: MailboxOAuthConfig;
  fetchImpl?: typeof fetch;
  enqueueOutbox?: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  notifyTeamPush?: (alert: TeamInboxPushAlert) => Promise<void>;
  slaMinutes?: number;
  now?: () => Date;
}

/**
 * Orchestrates 2-way Gmail and Microsoft 365 OAuth mailbox connections, token encryption & refresh,
 * durable `mailbox.sync.due` outbox scheduling, and deduplicated Inbox ingestion.
 */
export class MailboxSyncService {
  private readonly store: MailboxConnectionStore;
  private readonly inboxStore: InboxStore;
  private readonly sseHub?: InboxSseHub;
  private readonly oauthConfig: MailboxOAuthConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly enqueueOutbox: (input: EnqueueOutboxEventInput) => Promise<unknown>;
  private readonly notifyTeamPush?: (alert: TeamInboxPushAlert) => Promise<void>;
  private readonly slaMinutes: number;
  private readonly now: () => Date;

  constructor(options: MailboxSyncServiceOptions) {
    this.store = options.store;
    this.inboxStore = options.inboxStore;
    this.sseHub = options.sseHub;
    this.oauthConfig = options.oauthConfig ?? {};
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.enqueueOutbox = options.enqueueOutbox ?? enqueueOutboxEvent;
    this.notifyTeamPush = options.notifyTeamPush;
    this.slaMinutes = options.slaMinutes ?? 15;
    this.now = options.now ?? (() => new Date());
  }

  async connectMailbox(
    ctx: { workspaceId: string; organizationId: string; userId?: string },
    rawInput: unknown
  ): Promise<PublicMailboxConnection> {
    const parsed = MailboxConnectSchema.parse(rawInput);
    const adapter = createMailboxProviderAdapter(parsed.provider, this.oauthConfig, this.fetchImpl);
    const oauth = await adapter.exchangeAuthCode({
      authorizationCode: parsed.authorizationCode,
      redirectUri: parsed.redirectUri,
      codeVerifier: parsed.codeVerifier,
      fallbackEmailAddress: parsed.emailAddress,
    });

    const expiresAt = new Date(this.now().getTime() + oauth.expiresInSeconds * 1000);
    const stored = await this.store.upsertConnection({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      provider: parsed.provider,
      emailAddress: oauth.emailAddress,
      tokens: { accessToken: oauth.accessToken, refreshToken: oauth.refreshToken },
      tokenExpiresAt: expiresAt,
      syncInbound: parsed.syncInbound,
      syncOutbound: parsed.syncOutbound,
      labelFilter: parsed.labelFilter,
      syncCursor: oauth.initialCursor,
    });
    return toPublicMailboxConnection(stored);
  }

  async listMailboxes(workspaceId: string): Promise<PublicMailboxConnection[]> {
    const items = await this.store.listByWorkspace(workspaceId);
    return items.map(toPublicMailboxConnection);
  }

  async triggerSync(
    ctx: { workspaceId: string; organizationId: string },
    connectionId: string,
    rawInput: unknown
  ): Promise<{ queued: true; connectionId: string }> {
    const parsed = MailboxSyncTriggerSchema.parse(rawInput ?? {});
    const conn = await this.store.findById(ctx.workspaceId, connectionId);
    if (!conn) {
      throw new MailboxSyncError(404, 'Mailbox connection not found', 'MAILBOX_NOT_FOUND');
    }

    await this.enqueueOutbox({
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      eventType: 'mailbox.sync.due',
      aggregateType: 'mailbox_connection',
      aggregateId: connectionId,
      idempotencyKey: `mailbox-sync:${ctx.workspaceId}:${connectionId}:${this.now().getTime()}:${randomUUID().slice(0, 8)}`,
      payload: {
        connectionId,
        maxMessages: parsed.maxMessages,
        fullResync: parsed.fullResync,
        ...(parsed.sinceCursor ? { sinceCursor: parsed.sinceCursor } : {}),
      },
      nextAttemptAt: this.now(),
    });
    return { queued: true, connectionId };
  }

  private async prepareActiveAdapter(workspaceId: string, connectionId: string): Promise<{
    conn: StoredMailboxConnection;
    adapter: MailboxProviderAdapter;
    accessToken: string;
  }> {
    const conn = await this.store.findById(workspaceId, connectionId);
    if (!conn) throw new MailboxSyncError(404, 'Mailbox connection not found', 'MAILBOX_NOT_FOUND');
    if (conn.status === 'DISCONNECTED') {
      throw new MailboxSyncError(409, 'Mailbox connection is disconnected', 'MAILBOX_DISCONNECTED');
    }
    const adapter = createMailboxProviderAdapter(conn.provider, this.oauthConfig, this.fetchImpl);
    const decrypted = this.store.decryptConnectionTokens(conn);
    let accessToken = decrypted.accessToken;
    let refreshToken = decrypted.refreshToken;
    const now = this.now();

    if (conn.tokenExpiresAt && conn.tokenExpiresAt.getTime() <= now.getTime() + 60_000) {
      const refreshed = await adapter.refreshAccessToken(refreshToken);
      accessToken = refreshed.accessToken;
      refreshToken = refreshed.refreshToken ?? refreshToken;
      await this.store.updateSyncState(workspaceId, connectionId, {
        tokens: { accessToken, refreshToken },
        tokenExpiresAt: new Date(now.getTime() + refreshed.expiresInSeconds * 1000),
        status: 'ACTIVE',
        lastError: null,
      });
    }
    return { conn, adapter, accessToken };
  }

  private async handleSyncFailure(workspaceId: string, connectionId: string, err: unknown): Promise<never> {
    if (err instanceof MailboxSyncError && err.code === 'OAUTH_REVOKED') {
      await this.store.updateSyncState(workspaceId, connectionId, {
        status: 'NEEDS_REAUTH',
        lastError: err.message,
      });
    } else {
      await this.store.updateSyncState(workspaceId, connectionId, {
        lastError: err instanceof Error ? err.message : 'Mailbox sync error',
      });
    }
    throw err;
  }

  async syncConnectionNow(
    workspaceId: string,
    connectionId: string,
    options: { maxMessages?: number; fullResync?: boolean; sinceCursor?: string } = {}
  ): Promise<MailboxSyncSummary> {
    try {
      const { conn, adapter, accessToken } = await this.prepareActiveAdapter(workspaceId, connectionId);
      const now = this.now();
      const poll = await adapter.pollMessages({
        accessToken,
        sinceCursor: options.fullResync ? undefined : options.sinceCursor ?? conn.syncCursor,
        maxMessages: options.maxMessages ?? 50,
        labelFilter: conn.labelFilter,
      });

      let ingestedCount = 0;
      let deduplicatedCount = 0;
      const ingestDeps = {
        inboxStore: this.inboxStore,
        sseHub: this.sseHub,
        notifyTeamPush: this.notifyTeamPush,
        slaMinutes: this.slaMinutes,
        now,
      };
      for (const msg of poll.messages) {
        const isDuplicate = await ingestInboundMailboxMessage(
          ingestDeps,
          conn.organizationId,
          workspaceId,
          msg
        );
        if (isDuplicate) deduplicatedCount += 1;
        else ingestedCount += 1;
      }

      await this.store.updateSyncState(workspaceId, connectionId, {
        ...(poll.nextCursor ? { syncCursor: poll.nextCursor } : {}),
        status: 'ACTIVE',
        lastSyncedAt: now,
        lastError: null,
      });

      return {
        connectionId,
        ingestedCount,
        deduplicatedCount,
        nextCursor: poll.nextCursor ?? conn.syncCursor,
      };
    } catch (err) {
      return this.handleSyncFailure(workspaceId, connectionId, err);
    }
  }

  async sendMailboxReply(
    workspaceId: string,
    connectionId: string,
    rawInput: unknown
  ): Promise<{ externalMessageId: string; provider: StoredMailboxConnection['provider'] }> {
    const parsed = MailboxSendInputSchema.parse(rawInput);
    try {
      const { conn, adapter, accessToken } = await this.prepareActiveAdapter(workspaceId, connectionId);
      if (!conn.syncOutbound) {
        throw new MailboxSyncError(409, 'Outbound mailbox sync is disabled for this connection', 'OUTBOUND_SYNC_DISABLED');
      }

      let existingThreadKey: string | undefined;
      const thread = parsed.threadId
        ? await this.inboxStore.findThreadById(workspaceId, parsed.threadId)
        : null;
      if (parsed.threadId && !thread) {
        throw new MailboxSyncError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');
      }
      if (thread) existingThreadKey = thread.externalThreadKey;

      const sent = await adapter.sendMessage({
        accessToken,
        toEmail: parsed.toEmail,
        subject: parsed.subject,
        bodyText: parsed.bodyText,
        threadKey: existingThreadKey,
      });

      const now = this.now();
      if (thread) {
        const updated = await this.inboxStore.appendMessageAndUpdate(
          workspaceId,
          thread.id,
          {
            id: randomUUID(),
            direction: 'outbound',
            channel: 'email',
            body: parsed.bodyText,
            subject: parsed.subject,
            mediaUrls: [],
            isInternal: false,
            isAiGenerated: false,
            mentionedUserIds: [],
            externalMessageId: sent.externalMessageId,
            deliveryStatus: 'SENT',
            createdAt: now,
          },
          { lastMessageAt: now, lastDirection: 'outbound', slaBreached: false, unreadCount: 0 }
        );
        if (updated) {
          this.sseHub?.publish(workspaceId, 'thread.updated', { thread: toPublicInboxThread(updated) });
        }
      }
      return { externalMessageId: sent.externalMessageId, provider: conn.provider };
    } catch (err) {
      return this.handleSyncFailure(workspaceId, connectionId, err);
    }
  }
}
