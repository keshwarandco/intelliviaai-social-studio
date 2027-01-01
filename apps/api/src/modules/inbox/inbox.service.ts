import { randomUUID } from 'node:crypto';
import { InboxNoteSchema, InboxReplySchema, type InboxChannel } from '@intellivia/shared';
import type { UnifiedAIService } from '../ai-studio/unified-ai.service.js';
import type { BrandKitService } from '../catalog/brand-kit.service.js';
import type { SubjectService } from '../catalog/subject.service.js';
import type { ComplianceDecision } from '../compliance/preflight.service.js';
import type { MessagingService, PublicDeliveryReceipt } from '../messaging/messaging.service.js';
import {
  InboxAiDraftRequestSchema,
  InboxError,
  ListInboxThreadsQuerySchema,
  UpdateThreadStatusSchema,
  toPublicInboxThread,
  type InboxMessageRecord,
  type PublicInboxMessage,
  type PublicInboxThread,
  type SocialReplyDispatcher,
  type StoredInboxThread,
  type TeamInboxPushAlert,
} from './inbox.helpers.js';
import { InboxSseHub } from './inbox.sse.js';
import { InMemoryInboxStore, MongoInboxStore, type InboxStore } from './inbox.store.js';
import {
  processInboundEmailWebhook,
  processSocialWebhook,
  type WebhookResult,
} from './inbox.webhooks.js';

export {
  InMemoryInboxStore,
  InboxError,
  InboxSseHub,
  MongoInboxStore,
  toPublicInboxThread,
  type InboxStore,
  type PublicInboxMessage,
  type PublicInboxThread,
  type SocialReplyDispatcher,
  type StoredInboxThread,
  type TeamInboxPushAlert,
};

const DEFAULT_SLA_MINUTES = 15;

export interface InboxServiceOptions {
  store?: InboxStore;
  sseHub?: InboxSseHub;
  messagingService: Pick<MessagingService, 'sendDirectMessage'>;
  unifiedAIService: Pick<UnifiedAIService, 'generatePostVariations'>;
  brandKitService: Pick<BrandKitService, 'getBrandKit'>;
  subjectService: Pick<SubjectService, 'getSubject'>;
  notifyTeamPush?: (alert: TeamInboxPushAlert) => Promise<void>;
  dispatchSocialReply?: SocialReplyDispatcher;
  resendWebhookSecret?: string;
  metaWebhookSecret?: string;
  slaMinutes?: number;
  now?: () => Date;
}

export class InboxService {
  private readonly store: InboxStore;
  public readonly sseHub: InboxSseHub;
  private readonly messagingService: Pick<MessagingService, 'sendDirectMessage'>;
  private readonly unifiedAIService: Pick<UnifiedAIService, 'generatePostVariations'>;
  private readonly brandKitService: Pick<BrandKitService, 'getBrandKit'>;
  private readonly subjectService: Pick<SubjectService, 'getSubject'>;
  private readonly notifyTeamPush?: (alert: TeamInboxPushAlert) => Promise<void>;
  private readonly dispatchSocialReply?: SocialReplyDispatcher;
  private readonly resendWebhookSecret: string;
  private readonly metaWebhookSecret: string;
  private readonly slaMinutes: number;
  private readonly now: () => Date;

  constructor(options: InboxServiceOptions) {
    this.store = options.store ?? new MongoInboxStore();
    this.sseHub = options.sseHub ?? new InboxSseHub();
    this.messagingService = options.messagingService;
    this.unifiedAIService = options.unifiedAIService;
    this.brandKitService = options.brandKitService;
    this.subjectService = options.subjectService;
    this.notifyTeamPush = options.notifyTeamPush;
    this.dispatchSocialReply = options.dispatchSocialReply;
    this.resendWebhookSecret = (options.resendWebhookSecret ?? '').trim();
    this.metaWebhookSecret = (options.metaWebhookSecret ?? '').trim();
    this.slaMinutes = options.slaMinutes ?? DEFAULT_SLA_MINUTES;
    this.now = options.now ?? (() => new Date());
  }

  async listThreads(workspaceId: string, rawFilter: unknown): Promise<PublicInboxThread[]> {
    const filter = ListInboxThreadsQuerySchema.parse(rawFilter ?? {});
    const now = this.now();
    const threads = await this.store.listThreads(workspaceId, {
      channel: filter.channel,
      status: filter.status,
      limit: filter.limit,
    });
    const mapped = threads.map((t) => toPublicInboxThread(t, { now }));
    if (filter.slaBreached === 'true') return mapped.filter((t) => t.slaBreached);
    if (filter.slaBreached === 'false') return mapped.filter((t) => !t.slaBreached);
    return mapped;
  }

  async getThread(workspaceId: string, threadId: string): Promise<PublicInboxThread> {
    const thread = await this.store.findThreadById(workspaceId, threadId);
    if (!thread) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');
    return toPublicInboxThread(thread, { now: this.now() });
  }

  async updateThreadStatus(workspaceId: string, threadId: string, rawInput: unknown): Promise<PublicInboxThread> {
    const parsed = UpdateThreadStatusSchema.parse(rawInput);
    const updated = await this.store.updateThread(workspaceId, threadId, {
      status: parsed.status,
      snoozedUntil: parsed.status === 'SNOOZED' ? (parsed.snoozedUntil ?? null) : null,
      ...(parsed.status === 'RESOLVED' ? { slaBreached: false, slaDueAt: null, unreadCount: 0 } : {}),
    });
    if (!updated) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');
    const pub = toPublicInboxThread(updated, { now: this.now() });
    this.sseHub.publish(workspaceId, 'thread.updated', { thread: pub });
    return pub;
  }

  async replyToThread(params: {
    workspaceId: string;
    organizationId: string;
    threadId: string;
    actorUserId: string;
    rawInput: unknown;
  }): Promise<{
    thread: PublicInboxThread;
    message: PublicInboxMessage;
    deliveryReceipt?: PublicDeliveryReceipt;
    decision?: ComplianceDecision;
  }> {
    const parsed = InboxReplySchema.parse(params.rawInput);
    const thread = await this.store.findThreadById(params.workspaceId, params.threadId);
    if (!thread) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');

    const targetChannel = parsed.channel ?? thread.channel;
    const delivery = await this.dispatchOutboundReply({
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      thread,
      targetChannel,
      body: parsed.body,
      subject: parsed.subject,
      mediaUrls: parsed.mediaUrls,
    });

    const now = this.now();
    const record: InboxMessageRecord = {
      id: randomUUID(),
      direction: 'outbound',
      channel: targetChannel,
      body: parsed.body,
      subject: parsed.subject,
      mediaUrls: parsed.mediaUrls,
      isInternal: false,
      isAiGenerated: parsed.isAiGenerated,
      authorUserId: params.actorUserId,
      mentionedUserIds: [],
      externalMessageId: delivery.externalMessageId,
      deliveryReceiptId: delivery.receipt?.id,
      deliveryStatus: delivery.status,
      createdAt: now,
    };

    const updated = await this.store.appendMessageAndUpdate(params.workspaceId, thread.id, record, {
      status: 'OPEN',
      lastMessageAt: now,
      lastDirection: 'outbound',
      slaDueAt: null,
      slaBreached: false,
      unreadCount: 0,
    });
    if (!updated) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');

    const pub = toPublicInboxThread(updated, { now });
    const message = pub.messages[pub.messages.length - 1];
    this.sseHub.publish(params.workspaceId, 'thread.updated', { thread: pub, message });
    return {
      thread: pub,
      message,
      ...(delivery.receipt ? { deliveryReceipt: delivery.receipt } : {}),
      ...(delivery.decision ? { decision: delivery.decision } : {}),
    };
  }

  async addInternalNote(params: {
    workspaceId: string;
    threadId: string;
    actorUserId: string;
    rawInput: unknown;
  }): Promise<{ thread: PublicInboxThread; note: PublicInboxMessage }> {
    const parsed = InboxNoteSchema.parse(params.rawInput);
    const thread = await this.store.findThreadById(params.workspaceId, params.threadId);
    if (!thread) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');

    const now = this.now();
    const record: InboxMessageRecord = {
      id: randomUUID(),
      direction: 'internal',
      channel: thread.channel,
      body: parsed.body,
      mediaUrls: [],
      isInternal: true,
      isAiGenerated: false,
      authorUserId: params.actorUserId,
      mentionedUserIds: parsed.mentionedUserIds,
      createdAt: now,
    };

    const updated = await this.store.appendMessageAndUpdate(params.workspaceId, thread.id, record, {
      lastMessageAt: now,
    });
    if (!updated) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');

    const pub = toPublicInboxThread(updated, { now });
    const note = pub.messages[pub.messages.length - 1];
    this.sseHub.publish(params.workspaceId, 'thread.note_added', { threadId: pub.id, note });
    return { thread: pub, note };
  }

  async generateAiDraft(params: {
    workspaceId: string;
    organizationId: string;
    threadId: string;
    rawInput: unknown;
  }) {
    const parsed = InboxAiDraftRequestSchema.parse(params.rawInput ?? {});
    const thread = await this.store.findThreadById(params.workspaceId, params.threadId);
    if (!thread) throw new InboxError(404, 'Inbox thread not found', 'THREAD_NOT_FOUND');

    const [brandKit, subject] = await Promise.all([
      this.brandKitService.getBrandKit(params.workspaceId).catch(() => null),
      parsed.subjectId ? this.subjectService.getSubject(params.workspaceId, parsed.subjectId) : Promise.resolve(null),
    ]);

    const transcript = thread.messages
      .filter((m) => !m.isInternal)
      .slice(-8)
      .map((m) => `${m.direction === 'inbound' ? 'Customer' : 'Agent'}: ${m.body}`)
      .join('\n');

    const promptParts = [
      `Draft a helpful ${thread.channel} support reply to the customer conversation below.`,
      ...(parsed.toneHint ? [`Tone: ${parsed.toneHint}.`] : []),
      ...(parsed.instructions ? [`Instructions: ${parsed.instructions}`] : []),
      `Conversation:\n${transcript || thread.subject || 'New inquiry'}`,
    ];

    const result = await this.unifiedAIService.generatePostVariations({
      workspaceId: params.workspaceId,
      organizationId: params.organizationId,
      brandKit: brandKit ?? undefined,
      subject: subject ?? undefined,
      channel: thread.channel,
      locale: parsed.locale ?? brandKit?.primaryLanguage ?? 'en-GB',
      prompt: promptParts.join('\n\n'),
      count: 1,
      preferredProvider: parsed.preferredProvider,
    });

    const first = result.variations[0];
    return {
      threadId: thread.id,
      draft: first.body,
      outputWithDisclaimer: first.outputWithDisclaimer,
      isAiGenerated: true as const,
      provider: result.provider,
      model: result.model,
      claimAudit: result.claimAudit,
      brandGrounded: Boolean(brandKit),
      ...(subject?.id ? { subjectId: subject.id } : {}),
    };
  }

  async handleInboundEmailWebhook(params: {
    rawBody: string;
    headers: Record<string, string | undefined>;
  }): Promise<WebhookResult> {
    return processInboundEmailWebhook(this.webhookDeps(), params);
  }

  async handleSocialWebhook(params: {
    rawBody: string;
    signatureHeader: string | undefined;
  }): Promise<WebhookResult> {
    return processSocialWebhook(this.webhookDeps(), params);
  }

  private webhookDeps() {
    return {
      store: this.store,
      sseHub: this.sseHub,
      resendWebhookSecret: this.resendWebhookSecret,
      metaWebhookSecret: this.metaWebhookSecret,
      slaMinutes: this.slaMinutes,
      now: this.now,
      notifyTeamPush: this.notifyTeamPush,
    };
  }

  private async dispatchOutboundReply(input: {
    workspaceId: string;
    organizationId: string;
    thread: StoredInboxThread;
    targetChannel: InboxChannel;
    body: string;
    subject?: string;
    mediaUrls: string[];
  }): Promise<{
    receipt?: PublicDeliveryReceipt;
    decision?: ComplianceDecision;
    externalMessageId?: string;
    status: InboxMessageRecord['deliveryStatus'];
  }> {
    if (input.targetChannel === 'email' || input.targetChannel === 'whatsapp') {
      if (!input.thread.contactId) {
        throw new InboxError(422, 'Thread has no linked contactId for outbound messaging delivery', 'MISSING_CONTACT_ID');
      }
      const sendResult = await this.messagingService.sendDirectMessage({
        workspaceId: input.workspaceId,
        organizationId: input.organizationId,
        rawInput: {
          contactId: input.thread.contactId,
          channel: input.targetChannel,
          ...(input.targetChannel === 'email'
            ? { subject: input.subject ?? input.thread.subject ?? 'Re: Support Inquiry', replyToToken: input.thread.replyToken }
            : {}),
          body: input.body,
        },
      });
      if (sendResult.httpStatus === 422 || sendResult.receipt.status === 'FAILED') {
        throw new InboxError(
          422,
          sendResult.decision.reason ?? sendResult.receipt.errorMessage ?? 'Outbound delivery blocked',
          sendResult.decision.code ?? sendResult.receipt.errorCode ?? 'DELIVERY_FAILED'
        );
      }
      return { receipt: sendResult.receipt, decision: sendResult.decision, status: sendResult.receipt.status };
    }
    if (input.targetChannel === 'chatbot') return { status: 'SENT' };
    if (!this.dispatchSocialReply) {
      throw new InboxError(
        503,
        `Outbound social reply dispatcher is not configured for "${input.targetChannel}"`,
        'SOCIAL_DISPATCH_UNCONFIGURED'
      );
    }
    const dispatched = await this.dispatchSocialReply({
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      channel: input.targetChannel,
      externalThreadKey: input.thread.externalThreadKey,
      body: input.body,
      mediaUrls: input.mediaUrls,
    });
    return { externalMessageId: dispatched.externalMessageId, status: 'SENT' };
  }
}
