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
import { createMailboxProviderAdapter } from './mailbox-sync.providers.js';
import { MongoMailboxSyncStore } from './mailbox-sync.store.js';
import {
  MailboxSyncError,
  toPublicMailboxConnection,
  type MailboxConnectionStore,
  type MailboxOAuthConfig,
  type MailboxSyncSummary,
  type PublicMailboxConnection,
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

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 11000
  );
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

  async syncConnectionNow(
    workspaceId: string,
    connectionId: string,
    options: { maxMessages?: number; fullResync?: boolean; sinceCursor?: string } = {}
  ): Promise<MailboxSyncSummary> {
    const conn = await this.store.findById(workspaceId, connectionId);
    if (!conn) {
      throw new MailboxSyncError(404, 'Mailbox connection not found', 'MAILBOX_NOT_FOUND');
    }
    if (conn.status === 'DISCONNECTED') {
      throw new MailboxSyncError(409, 'Mailbox connection is disconnected', 'MAILBOX_DISCONNECTED');
    }

    const adapter = createMailboxProviderAdapter(conn.provider, this.oauthConfig, this.fetchImpl);
    const decrypted = this.store.decryptConnectionTokens(conn);
    let accessToken = decrypted.accessToken;
    let refreshToken = decrypted.refreshToken;
    const now = this.now();

    try {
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

      const poll = await adapter.pollMessages({
        accessToken,
        sinceCursor: options.fullResync ? undefined : options.sinceCursor ?? conn.syncCursor,
        maxMessages: options.maxMessages ?? 50,
        labelFilter: conn.labelFilter,
      });

      let ingestedCount = 0;
      let deduplicatedCount = 0;
      for (const msg of poll.messages) {
        const isDuplicate = await this.ingestInboundMessage(conn.organizationId, workspaceId, msg);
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
  }

  private async ingestInboundMessage(
    organizationId: string,
    workspaceId: string,
    msg: {
      externalMessageId: string;
      externalThreadKey: string;
      fromEmail: string;
      fromName?: string;
      subject?: string;
      bodyText: string;
      receivedAt: Date;
    }
  ): Promise<boolean> {
    const now = this.now();
    const record = {
      id: randomUUID(),
      direction: 'inbound' as const,
      channel: 'email' as const,
      body: msg.bodyText,
      subject: msg.subject,
      mediaUrls: [],
      isInternal: false,
      isAiGenerated: false,
      mentionedUserIds: [],
      externalMessageId: msg.externalMessageId,
      deliveryStatus: 'RECEIVED' as const,
      createdAt: msg.receivedAt,
    };
    const inboundPatch = {
      status: 'OPEN' as const,
      lastMessageAt: msg.receivedAt,
      lastDirection: 'inbound' as const,
      slaDueAt: new Date(now.getTime() + this.slaMinutes * 60_000),
      slaBreached: false,
      ...(msg.fromName ? { contactName: msg.fromName } : {}),
    };

    const existing = await this.inboxStore.findThreadByExternalKey(
      workspaceId,
      'email',
      msg.externalThreadKey
    );
    let resultThread;
    let deduplicated = false;

    if (existing) {
      const appended = await this.inboxStore.appendInboundMessage(
        workspaceId,
        existing.id,
        record,
        inboundPatch
      );
      if (!appended) return true;
      resultThread = appended.thread;
      deduplicated = appended.deduplicated;
    } else {
      try {
        resultThread = await this.inboxStore.createThread({
          workspaceId,
          organizationId,
          contactName: msg.fromName,
          contactEmail: msg.fromEmail,
          channel: 'email',
          externalThreadKey: msg.externalThreadKey,
          status: 'OPEN',
          subject: msg.subject,
          slaDueAt: inboundPatch.slaDueAt,
          slaBreached: false,
          lastMessageAt: msg.receivedAt,
          lastDirection: 'inbound',
          unreadCount: 1,
          messages: [record],
        });
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
        const winner = await this.inboxStore.findThreadByExternalKey(
          workspaceId,
          'email',
          msg.externalThreadKey
        );
        if (!winner) throw err;
        const appended = await this.inboxStore.appendInboundMessage(
          workspaceId,
          winner.id,
          record,
          inboundPatch
        );
        if (!appended) return true;
        resultThread = appended.thread;
        deduplicated = appended.deduplicated;
      }
    }

    if (!deduplicated && resultThread) {
      const publicThread = toPublicInboxThread(resultThread);
      this.sseHub?.publish(workspaceId, 'message.received', { thread: publicThread });
      if (this.notifyTeamPush) {
        await this.notifyTeamPush({
          workspaceId,
          threadId: publicThread.id,
          channel: 'email',
          preview: msg.bodyText.slice(0, 140),
        }).catch(() => undefined);
      }
    }
    return deduplicated;
  }
}
