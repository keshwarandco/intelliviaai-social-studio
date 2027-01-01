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
  now: Date
): Promise<WebhookResult> {
  const pub = toPublicInboxThread(thread, { now });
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

export async function processInboundEmailWebhook(
  deps: WebhookRuntimeDeps,
  params: { rawBody: string; headers: Record<string, string | undefined> }
): Promise<WebhookResult> {
  if (!deps.resendWebhookSecret) {
    throw new InboxError(503, 'Inbound email webhook secret is not configured', 'WEBHOOK_NOT_CONFIGURED');
  }
  if (!verifyInboundEmailHmac(params.rawBody, params.headers, deps.resendWebhookSecret)) {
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
  const body = payload.textBody?.trim() || stripHtmlTags(payload.htmlBody ?? '');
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

  const updated = await deps.store.appendMessageAndUpdate(thread.workspaceId, thread.id, record, {
    status: 'OPEN',
    lastMessageAt: now,
    lastDirection: 'inbound',
    slaDueAt: new Date(now.getTime() + deps.slaMinutes * 60_000),
    slaBreached: false,
    unreadCount: thread.unreadCount + 1,
    ...(payload.fromName ? { contactName: payload.fromName } : {}),
  });
  if (!updated) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');
  return publishResult(deps, updated, 'email', body, now);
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

  const existing = await deps.store.findThreadByExternalKey(
    account.workspaceId,
    parsed.channel,
    parsed.externalThreadKey
  );
  const saved = existing
    ? await deps.store.appendMessageAndUpdate(account.workspaceId, existing.id, record, {
        status: 'OPEN',
        lastMessageAt: msgTime,
        lastDirection: 'inbound',
        slaDueAt: new Date(now.getTime() + deps.slaMinutes * 60_000),
        slaBreached: false,
        unreadCount: existing.unreadCount + 1,
        ...(parsed.senderName ? { contactName: parsed.senderName } : {}),
      })
    : await deps.store.createThread({
        workspaceId: account.workspaceId,
        organizationId: account.organizationId,
        contactName: parsed.senderName,
        contactEmail: parsed.senderEmail,
        contactPhone: parsed.senderPhone,
        channel: parsed.channel,
        externalThreadKey: parsed.externalThreadKey,
        status: 'OPEN',
        subject: parsed.subject,
        slaDueAt: new Date(now.getTime() + deps.slaMinutes * 60_000),
        slaBreached: false,
        lastMessageAt: msgTime,
        lastDirection: 'inbound',
        unreadCount: 1,
        messages: [record],
      });

  if (!saved) throw new InboxError(500, 'Failed to persist inbound social message');
  return publishResult(deps, saved, parsed.channel, parsed.body, now);
}
