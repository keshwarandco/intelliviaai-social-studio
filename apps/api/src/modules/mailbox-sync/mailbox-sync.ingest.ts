import { randomUUID } from 'node:crypto';
import { toPublicInboxThread, type TeamInboxPushAlert } from '../inbox/inbox.helpers.js';
import { InboxSseHub } from '../inbox/inbox.sse.js';
import type { InboxStore } from '../inbox/inbox.store.js';

export interface InboundMailboxMessageInput {
  externalMessageId: string;
  externalThreadKey: string;
  fromEmail: string;
  fromName?: string;
  subject?: string;
  bodyText: string;
  receivedAt: Date;
}

export interface IngestInboundDeps {
  inboxStore: InboxStore;
  sseHub?: InboxSseHub;
  notifyTeamPush?: (alert: TeamInboxPushAlert) => Promise<void>;
  slaMinutes: number;
  now: Date;
}

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 11000
  );
}

/**
 * Deduplicates and ingests an inbound Gmail/M365 email message into an InboxThread,
 * publishing an SSE update and triggering team push alerts only when newly ingested.
 */
export async function ingestInboundMailboxMessage(
  deps: IngestInboundDeps,
  organizationId: string,
  workspaceId: string,
  msg: InboundMailboxMessageInput
): Promise<boolean> {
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
    slaDueAt: new Date(deps.now.getTime() + deps.slaMinutes * 60_000),
    slaBreached: false,
    ...(msg.fromName ? { contactName: msg.fromName } : {}),
  };

  const existing = await deps.inboxStore.findThreadByExternalKey(
    workspaceId,
    'email',
    msg.externalThreadKey
  );
  let resultThread;
  let deduplicated = false;

  if (existing) {
    const appended = await deps.inboxStore.appendInboundMessage(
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
      resultThread = await deps.inboxStore.createThread({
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
      const winner = await deps.inboxStore.findThreadByExternalKey(
        workspaceId,
        'email',
        msg.externalThreadKey
      );
      if (!winner) throw err;
      const appended = await deps.inboxStore.appendInboundMessage(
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
    deps.sseHub?.publish(workspaceId, 'message.received', { thread: publicThread });
    if (deps.notifyTeamPush) {
      await deps
        .notifyTeamPush({
          workspaceId,
          threadId: publicThread.id,
          channel: 'email',
          preview: msg.bodyText.slice(0, 140),
        })
        .catch(() => undefined);
    }
  }
  return deduplicated;
}
