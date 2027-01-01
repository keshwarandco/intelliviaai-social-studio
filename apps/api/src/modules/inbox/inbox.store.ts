import type { InboxChannel, InboxThreadStatus } from '@intellivia/shared';
import {
  generateInboxReplyToken,
  InboxThreadModel,
  type InboxDirection,
  type InboxThreadDoc,
} from '../../models/inbox-thread.model.js';
import { WorkspaceIntegrationModel } from '../../models/workspace-integration.model.js';
import { WorkspaceModel } from '../../models/workspace.model.js';
import { isValidObjectIdValue, runWithSystemTenantBypass } from '../../plugins/tenant-plugin.js';
import type { InboxMessageRecord, StoredInboxThread } from './inbox.helpers.js';
import { InMemoryInboxStore } from './inbox.memory-store.js';

export { InMemoryInboxStore };

export interface CreateInboxThreadInput {
  workspaceId: string;
  organizationId: string;
  contactId?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  channel: InboxChannel;
  externalThreadKey: string;
  replyToken?: string;
  status?: InboxThreadStatus;
  subject?: string;
  assignedUserId?: string;
  snoozedUntil?: Date;
  slaDueAt?: Date;
  slaBreached?: boolean;
  lastMessageAt?: Date;
  lastDirection?: InboxDirection;
  unreadCount?: number;
  messages?: InboxMessageRecord[];
}

export interface ThreadUpdatePatch {
  status?: InboxThreadStatus;
  subject?: string;
  assignedUserId?: string | null;
  snoozedUntil?: Date | null;
  slaDueAt?: Date | null;
  slaBreached?: boolean;
  lastMessageAt?: Date;
  lastDirection?: InboxDirection;
  unreadCount?: number;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
}

export interface ListInboxThreadsFilter {
  channel?: InboxChannel;
  status?: InboxThreadStatus;
  slaBreached?: boolean;
  now?: Date;
  limit?: number;
}

export interface AppendInboundResult {
  thread: StoredInboxThread;
  deduplicated: boolean;
}

export interface ResolvedWebhookAccount {
  workspaceId: string;
  organizationId: string;
}

export interface InboxStore {
  listThreads(workspaceId: string, filter?: ListInboxThreadsFilter): Promise<StoredInboxThread[]>;
  findThreadById(workspaceId: string, threadId: string): Promise<StoredInboxThread | null>;
  findThreadByExternalKey(
    workspaceId: string,
    channel: InboxChannel,
    externalThreadKey: string
  ): Promise<StoredInboxThread | null>;
  findThreadByReplyToken(replyToken: string): Promise<StoredInboxThread | null>;
  createThread(input: CreateInboxThreadInput): Promise<StoredInboxThread>;
  appendMessageAndUpdate(
    workspaceId: string,
    threadId: string,
    message: InboxMessageRecord,
    patch: ThreadUpdatePatch
  ): Promise<StoredInboxThread | null>;
  appendInboundMessage(
    workspaceId: string,
    threadId: string,
    message: InboxMessageRecord,
    patch: ThreadUpdatePatch
  ): Promise<AppendInboundResult | null>;
  updateThread(
    workspaceId: string,
    threadId: string,
    patch: ThreadUpdatePatch
  ): Promise<StoredInboxThread | null>;
  resolveIntegrationAccount(input: {
    channel: InboxChannel;
    accountExternalId: string;
  }): Promise<ResolvedWebhookAccount | null>;
}

type LeanInboxThread = InboxThreadDoc & { _id: { toHexString(): string } };

function mapMongoThread(doc: LeanInboxThread): StoredInboxThread {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    contactId: doc.contactId,
    contactName: doc.contactName,
    contactEmail: doc.contactEmail,
    contactPhone: doc.contactPhone,
    channel: doc.channel,
    externalThreadKey: doc.externalThreadKey,
    replyToken: doc.replyToken,
    status: doc.status,
    subject: doc.subject,
    assignedUserId: doc.assignedUserId,
    snoozedUntil: doc.snoozedUntil,
    slaDueAt: doc.slaDueAt,
    slaBreached: doc.slaBreached,
    lastMessageAt: doc.lastMessageAt,
    lastDirection: doc.lastDirection,
    unreadCount: doc.unreadCount,
    messages: (doc.messages ?? []).map((m) => ({
      ...m,
      mediaUrls: [...(m.mediaUrls ?? [])],
      mentionedUserIds: [...(m.mentionedUserIds ?? [])],
    })),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function buildUpdatePayload(patch: ThreadUpdatePatch): Record<string, unknown> {
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, 1> = {};
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) continue;
    if (val === null) $unset[key] = 1;
    else $set[key] = val;
  }
  const update: Record<string, unknown> = {};
  if (Object.keys($set).length > 0) update.$set = $set;
  if (Object.keys($unset).length > 0) update.$unset = $unset;
  return update;
}

function channelToIntegrationProviders(channel: InboxChannel): string[] {
  if (channel === 'whatsapp') return ['meta_whatsapp_cloud', 'meta'];
  if (channel === 'ig_dm' || channel === 'fb_dm' || channel === 'social_comment') return ['meta'];
  if (channel === 'gbp_review') return ['google_business'];
  if (channel === 'email') return ['resend_inbound_mx', 'ses_inbound_mx', 'resend_email'];
  return ['meta'];
}

export class MongoInboxStore implements InboxStore {
  async listThreads(workspaceId: string, filter: ListInboxThreadsFilter = {}): Promise<StoredInboxThread[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const now = filter.now ?? new Date();
    const query: Record<string, unknown> = { workspaceId };
    if (filter.channel) query.channel = filter.channel;
    if (filter.status) query.status = filter.status;
    if (filter.slaBreached === true) {
      if (filter.status && filter.status !== 'OPEN') return [];
      query.status = 'OPEN';
      query.lastDirection = 'inbound';
      query.$or = [{ slaBreached: true }, { slaDueAt: { $lte: now } }];
    } else if (filter.slaBreached === false) {
      query.$or = [
        { status: { $ne: 'OPEN' } },
        { lastDirection: { $ne: 'inbound' } },
        {
          slaBreached: { $ne: true },
          $or: [{ slaDueAt: { $exists: false } }, { slaDueAt: null }, { slaDueAt: { $gt: now } }],
        },
      ];
    }
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    const docs = await InboxThreadModel.find(query).sort({ lastMessageAt: -1 }).limit(limit).lean();
    return docs.map((d) => mapMongoThread(d as LeanInboxThread));
  }

  async findThreadById(workspaceId: string, threadId: string): Promise<StoredInboxThread | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(threadId)) return null;
    const doc = await InboxThreadModel.findOne({ workspaceId, _id: threadId }).lean();
    return doc ? mapMongoThread(doc as LeanInboxThread) : null;
  }

  async findThreadByExternalKey(
    workspaceId: string,
    channel: InboxChannel,
    externalThreadKey: string
  ): Promise<StoredInboxThread | null> {
    if (!isValidObjectIdValue(workspaceId)) return null;
    const doc = await InboxThreadModel.findOne({ workspaceId, channel, externalThreadKey }).lean();
    return doc ? mapMongoThread(doc as LeanInboxThread) : null;
  }

  async findThreadByReplyToken(replyToken: string): Promise<StoredInboxThread | null> {
    const trimmed = replyToken.trim();
    if (!trimmed) return null;
    const doc = await runWithSystemTenantBypass('inbound-email-reply-token-lookup', () =>
      InboxThreadModel.findOne({ replyToken: trimmed }).lean()
    );
    return doc ? mapMongoThread(doc as LeanInboxThread) : null;
  }

  async createThread(input: CreateInboxThreadInput): Promise<StoredInboxThread> {
    const created = await InboxThreadModel.create({
      ...input,
      replyToken: input.replyToken ?? generateInboxReplyToken(),
      status: input.status ?? 'OPEN',
      slaBreached: input.slaBreached ?? false,
      lastMessageAt: input.lastMessageAt ?? new Date(),
      lastDirection: input.lastDirection ?? 'inbound',
      unreadCount: input.unreadCount ?? 0,
      messages: input.messages ?? [],
    });
    return mapMongoThread(created.toObject() as LeanInboxThread);
  }

  async appendMessageAndUpdate(
    workspaceId: string,
    threadId: string,
    message: InboxMessageRecord,
    patch: ThreadUpdatePatch
  ): Promise<StoredInboxThread | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(threadId)) return null;
    const update = buildUpdatePayload(patch);
    update.$push = { messages: message };
    const updated = await InboxThreadModel.findOneAndUpdate(
      { workspaceId, _id: threadId },
      update,
      { new: true }
    ).lean();
    return updated ? mapMongoThread(updated as LeanInboxThread) : null;
  }

  async appendInboundMessage(
    workspaceId: string,
    threadId: string,
    message: InboxMessageRecord,
    patch: ThreadUpdatePatch
  ): Promise<AppendInboundResult | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(threadId)) return null;
    const filter: Record<string, unknown> = { workspaceId, _id: threadId };
    if (message.externalMessageId) {
      filter['messages.externalMessageId'] = { $ne: message.externalMessageId };
    }
    const update = buildUpdatePayload(patch);
    update.$push = { messages: message };
    update.$inc = { unreadCount: 1 };

    const updated = await InboxThreadModel.findOneAndUpdate(filter, update, { new: true }).lean();
    if (updated) {
      return { thread: mapMongoThread(updated as LeanInboxThread), deduplicated: false };
    }
    const existing = await this.findThreadById(workspaceId, threadId);
    return existing ? { thread: existing, deduplicated: true } : null;
  }

  async updateThread(
    workspaceId: string,
    threadId: string,
    patch: ThreadUpdatePatch
  ): Promise<StoredInboxThread | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(threadId)) return null;
    const update = buildUpdatePayload(patch);
    if (Object.keys(update).length === 0) return this.findThreadById(workspaceId, threadId);
    const updated = await InboxThreadModel.findOneAndUpdate(
      { workspaceId, _id: threadId },
      update,
      { new: true }
    ).lean();
    return updated ? mapMongoThread(updated as LeanInboxThread) : null;
  }

  async resolveIntegrationAccount(input: {
    channel: InboxChannel;
    accountExternalId: string;
  }): Promise<ResolvedWebhookAccount | null> {
    const providers = channelToIntegrationProviders(input.channel);
    const integration = await runWithSystemTenantBypass('social-webhook-account-lookup', () =>
      WorkspaceIntegrationModel.findOne({
        accountExternalId: input.accountExternalId,
        provider: { $in: providers },
        status: 'active',
      })
        .select('workspaceId')
        .lean()
    );
    if (!integration) return null;
    const workspace = await WorkspaceModel.findById(integration.workspaceId)
      .select('organizationId status')
      .lean();
    if (!workspace || workspace.status !== 'active') return null;
    return {
      workspaceId: integration.workspaceId.toHexString(),
      organizationId: workspace.organizationId.toHexString(),
    };
  }
}
