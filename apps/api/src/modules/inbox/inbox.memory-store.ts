import mongoose from 'mongoose';
import type { InboxChannel } from '@intellivia/shared';
import { generateInboxReplyToken } from '../../models/inbox-thread.model.js';
import type { InboxMessageRecord, StoredInboxThread } from './inbox.helpers.js';
import type {
  CreateInboxThreadInput,
  InboxStore,
  ListInboxThreadsFilter,
  ResolvedWebhookAccount,
  ThreadUpdatePatch,
} from './inbox.store.js';

function cloneMessage(m: InboxMessageRecord): InboxMessageRecord {
  return {
    ...m,
    mediaUrls: [...(m.mediaUrls ?? [])],
    mentionedUserIds: [...(m.mentionedUserIds ?? [])],
  };
}

function cloneThread(t: StoredInboxThread): StoredInboxThread {
  return {
    ...t,
    messages: t.messages.map(cloneMessage),
  };
}

function applyInMemoryPatch(patch: ThreadUpdatePatch): Partial<StoredInboxThread> {
  const result: Partial<StoredInboxThread> = {};
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) continue;
    (result as Record<string, unknown>)[key] = val === null ? undefined : val;
  }
  return result;
}

export class InMemoryInboxStore implements InboxStore {
  public readonly threads: StoredInboxThread[] = [];
  private readonly accounts = new Map<string, ResolvedWebhookAccount>();

  seedIntegrationAccount(input: {
    channel: InboxChannel;
    accountExternalId: string;
    workspaceId: string;
    organizationId: string;
  }): void {
    this.accounts.set(`${input.channel}:${input.accountExternalId}`, {
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
    });
  }

  async listThreads(workspaceId: string, filter: ListInboxThreadsFilter = {}): Promise<StoredInboxThread[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    return this.threads
      .filter(
        (t) =>
          t.workspaceId === workspaceId &&
          (!filter.channel || t.channel === filter.channel) &&
          (!filter.status || t.status === filter.status)
      )
      .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime())
      .slice(0, limit)
      .map(cloneThread);
  }

  async findThreadById(workspaceId: string, threadId: string): Promise<StoredInboxThread | null> {
    const found = this.threads.find((t) => t.workspaceId === workspaceId && t.id === threadId);
    return found ? cloneThread(found) : null;
  }

  async findThreadByExternalKey(
    workspaceId: string,
    channel: InboxChannel,
    externalThreadKey: string
  ): Promise<StoredInboxThread | null> {
    const found = this.threads.find(
      (t) => t.workspaceId === workspaceId && t.channel === channel && t.externalThreadKey === externalThreadKey
    );
    return found ? cloneThread(found) : null;
  }

  async findThreadByReplyToken(replyToken: string): Promise<StoredInboxThread | null> {
    const found = this.threads.find((t) => t.replyToken === replyToken.trim());
    return found ? cloneThread(found) : null;
  }

  async createThread(input: CreateInboxThreadInput): Promise<StoredInboxThread> {
    const now = new Date();
    const record: StoredInboxThread = {
      ...input,
      id: new mongoose.Types.ObjectId().toHexString(),
      replyToken: input.replyToken ?? generateInboxReplyToken(),
      status: input.status ?? 'OPEN',
      slaBreached: input.slaBreached ?? false,
      lastMessageAt: input.lastMessageAt ?? now,
      lastDirection: input.lastDirection ?? 'inbound',
      unreadCount: input.unreadCount ?? 0,
      messages: (input.messages ?? []).map(cloneMessage),
      createdAt: now,
      updatedAt: now,
    };
    this.threads.push(record);
    return cloneThread(record);
  }

  async appendMessageAndUpdate(
    workspaceId: string,
    threadId: string,
    message: InboxMessageRecord,
    patch: ThreadUpdatePatch
  ): Promise<StoredInboxThread | null> {
    const idx = this.threads.findIndex((t) => t.workspaceId === workspaceId && t.id === threadId);
    if (idx === -1) return null;
    const prev = this.threads[idx];
    const next: StoredInboxThread = {
      ...prev,
      ...applyInMemoryPatch(patch),
      messages: [...prev.messages, cloneMessage(message)],
      updatedAt: new Date(),
    };
    this.threads[idx] = next;
    return cloneThread(next);
  }

  async updateThread(
    workspaceId: string,
    threadId: string,
    patch: ThreadUpdatePatch
  ): Promise<StoredInboxThread | null> {
    const idx = this.threads.findIndex((t) => t.workspaceId === workspaceId && t.id === threadId);
    if (idx === -1) return null;
    const prev = this.threads[idx];
    const next: StoredInboxThread = { ...prev, ...applyInMemoryPatch(patch), updatedAt: new Date() };
    this.threads[idx] = next;
    return cloneThread(next);
  }

  async resolveIntegrationAccount(input: {
    channel: InboxChannel;
    accountExternalId: string;
  }): Promise<ResolvedWebhookAccount | null> {
    return this.accounts.get(`${input.channel}:${input.accountExternalId}`) ?? null;
  }
}
