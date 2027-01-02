import { randomUUID } from 'node:crypto';
import { InboundEmailWebhookSchema, type InboxChannel } from '@intellivia/shared';
import {
  InboxError,
  SocialWebhookSchema,
  parseReplyToToken,
  stripHtmlTags,
  toPublicInboxThread,
  verifyInboundEmailHmac,
  verifyMetaHubHmac,
  type InboxMessageRecord,
  type PublicInboxThread,
  type StoredInboxThread,
  type TeamInboxPushAlert,
} from './inbox.helpers.js';
import type { InboxSseHub } from './inbox.sse.js';
import type { InboxStore } from './inbox.store.js';

const MAX_INBOX_BODY_LENGTH = 100_000;

export interface WebhookRuntimeDeps {
  store: InboxStore;
  sseHub: InboxSseHub;
  resendWebhookSecret: string;
  metaWebhookSecret: string;
  slaMinutes: number;
  now: () => Date;
  notifyTeamPush?: (alert: TeamInboxPushAlert) => Promise<void>;
}

export interface WebhookResult {
  ok: true;
  workspaceId: string;
  thread: PublicInboxThread;
  deduplicated?: boolean;
  pushAlertStatus?: 'sent' | 'failed';
}

function buildInboundRecord(input: {
  channel: InboxChannel;
  body: string;
  subject?: string;
  mediaUrls?: string[];
  externalMessageId?: string;
  createdAt: Date;
}): InboxMessageRecord {
  return {
    id: randomUUID(),
    direction: 'inbound',
    channel: input.channel,
    body: input.body,
    subject: input.subject,
    mediaUrls: input.mediaUrls ?? [],
    isInternal: false,
    isAiGenerated: false,
    mentionedUserIds: [],
    externalMessageId: input.externalMessageId,
    deliveryStatus: 'RECEIVED',
    createdAt: input.createdAt,
  };
}

async function publishResult(
  deps: WebhookRuntimeDeps,
  thread: StoredInboxThread,
  channel: InboxChannel,
  body: string,
  now: Date,
  deduplicated: boolean
): Promise<WebhookResult> {
  const pub = toPublicInboxThread(thread, { now });
  if (deduplicated) {
    return { ok: true, workspaceId: thread.workspaceId, thread: pub, deduplicated: true };
  }
  deps.sseHub.publish(thread.workspaceId, 'message.received', { thread: pub });
  let pushAlertStatus: 'sent' | 'failed' | undefined;
  if (deps.notifyTeamPush) {
    try {
      await deps.notifyTeamPush({
        workspaceId: thread.workspaceId,
        threadId: pub.id,
        channel,
        preview: body.slice(0, 140),
      });
      pushAlertStatus = 'sent';
    } catch {
      pushAlertStatus = 'failed';
    }
  }
  return {
    ok: true,
    workspaceId: thread.workspaceId,
    thread: pub,
    ...(pushAlertStatus ? { pushAlertStatus } : {}),
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 11000);
}

export async function processInboundEmailWebhook(
  deps: WebhookRuntimeDeps,
  params: { rawBody: string; headers: Record<string, string | undefined> }
): Promise<WebhookResult> {
  if (!deps.resendWebhookSecret) {
    throw new InboxError(503, 'Inbound email webhook secret is not configured', 'WEBHOOK_NOT_CONFIGURED');
  }
  if (!verifyInboundEmailHmac(params.rawBody, params.headers, deps.resendWebhookSecret, deps.now)) {
    throw new InboxError(401, 'Invalid inbound email webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }

  const payload = InboundEmailWebhookSchema.parse(JSON.parse(params.rawBody) as unknown);
  const token = parseReplyToToken(payload.to);
  if (!token) {
    throw new InboxError(400, 'Recipient must match reply+<token>@inbound.intelliviaai.com', 'INVALID_REPLY_ADDRESS');
  }

  const thread = await deps.store.findThreadByReplyToken(token);
  if (!thread) {
    throw new InboxError(404, 'No inbox thread matches reply token', 'REPLY_TOKEN_NOT_FOUND');
  }

  const now = deps.now();
  const rawText = payload.textBody?.trim() || stripHtmlTags(payload.htmlBody ?? '');
  const body = rawText.slice(0, MAX_INBOX_BODY_LENGTH);
  if (!body) {
    throw new InboxError(400, 'Inbound email body is empty', 'EMPTY_BODY');
  }
  const record = buildInboundRecord({
    channel: 'email',
    body,
    subject: payload.subject || undefined,
    externalMessageId: payload.messageId,
    createdAt: payload.receivedAt ? new Date(payload.receivedAt) : now,
  });

  const appended = await deps.store.appendInboundMessage(thread.workspaceId, thread.id, record, {
    status: 'OPEN',
    lastMessageAt: now,
    lastDirection: 'inbound',
    slaDueAt: new Date(now.getTime() + deps.slaMinutes * 60_000),
    slaBreached: false,
    ...(payload.fromName ? { contactName: payload.fromName } : {}),
  });
  if (!appended) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');
  return publishResult(deps, appended.thread, 'email', body, now, appended.deduplicated);
}

export async function processSocialWebhook(
  deps: WebhookRuntimeDeps,
  params: { rawBody: string; signatureHeader: string | undefined }
): Promise<WebhookResult> {
  if (!deps.metaWebhookSecret) {
    throw new InboxError(503, 'Social webhook app secret is not configured', 'WEBHOOK_NOT_CONFIGURED');
  }
  if (!verifyMetaHubHmac(params.rawBody, params.signatureHeader, deps.metaWebhookSecret)) {
    throw new InboxError(401, 'Invalid social webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }

  const parsed = SocialWebhookSchema.parse(JSON.parse(params.rawBody) as unknown);
  const account = await deps.store.resolveIntegrationAccount({
    channel: parsed.channel,
    accountExternalId: parsed.accountExternalId,
  });
  if (!account) {
    throw new InboxError(404, 'No active workspace integration matches accountExternalId', 'ACCOUNT_NOT_FOUND');
  }

  const now = deps.now();
  const msgTime = parsed.receivedAt ? new Date(parsed.receivedAt) : now;
  const record = buildInboundRecord({
    channel: parsed.channel,
    body: parsed.body,
    subject: parsed.subject,
    mediaUrls: parsed.mediaUrls,
    externalMessageId: parsed.externalMessageId,
    createdAt: msgTime,
  });
  const inboundPatch = {
    status: 'OPEN' as const,
    lastMessageAt: msgTime,
    lastDirection: 'inbound' as const,
    slaDueAt: new Date(now.getTime() + deps.slaMinutes * 60_000),
    slaBreached: false,
    ...(parsed.senderName ? { contactName: parsed.senderName } : {}),
  };

  const existing = await deps.store.findThreadByExternalKey(
    account.workspaceId,
    parsed.channel,
    parsed.externalThreadKey
  );
  if (existing) {
    const appended = await deps.store.appendInboundMessage(account.workspaceId, existing.id, record, inboundPatch);
    if (!appended) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');
    return publishResult(deps, appended.thread, parsed.channel, parsed.body, now, appended.deduplicated);
  }

  try {
    const created = await deps.store.createThread({
      workspaceId: account.workspaceId,
      organizationId: account.organizationId,
      contactName: parsed.senderName,
      contactEmail: parsed.senderEmail,
      contactPhone: parsed.senderPhone,
      channel: parsed.channel,
      externalThreadKey: parsed.externalThreadKey,
      status: 'OPEN',
      subject: parsed.subject,
      slaDueAt: inboundPatch.slaDueAt,
      slaBreached: false,
      lastMessageAt: msgTime,
      lastDirection: 'inbound',
      unreadCount: 1,
      messages: [record],
    });
    return publishResult(deps, created, parsed.channel, parsed.body, now, false);
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      const winner = await deps.store.findThreadByExternalKey(
        account.workspaceId,
        parsed.channel,
        parsed.externalThreadKey
      );
      if (winner) {
        const appended = await deps.store.appendInboundMessage(account.workspaceId, winner.id, record, inboundPatch);
        if (appended) {
          return publishResult(deps, appended.thread, parsed.channel, parsed.body, now, appended.deduplicated);
        }
      }
    }
    throw err;
  }
}
