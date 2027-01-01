import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  INBOX_CHANNELS,
  INBOX_THREAD_STATUSES,
  InboxChannelSchema,
  InboxThreadStatusSchema,
  httpUrlSchema,
  type InboxChannel,
  type InboxThreadStatus,
} from '@intellivia/shared';
import { AiCopyProviderSchema } from '../ai-studio/unified-ai.service.js';
import type { InboxDirection, InboxMessageDeliveryStatus } from '../../models/inbox-thread.model.js';

const HEX_SHA256_REGEX = /^[0-9a-fA-F]{64}$/;
const REPLY_TO_REGEX = /^reply\+([a-zA-Z0-9_-]{16,128})@inbound\.intelliviaai\.com$/i;

export class InboxError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'InboxError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface InboxMessageRecord {
  id: string;
  direction: InboxDirection;
  channel: InboxChannel;
  body: string;
  subject?: string;
  mediaUrls: string[];
  isInternal: boolean;
  isAiGenerated: boolean;
  authorUserId?: string;
  authorName?: string;
  mentionedUserIds: string[];
  externalMessageId?: string;
  deliveryReceiptId?: string;
  deliveryStatus?: InboxMessageDeliveryStatus;
  createdAt: Date;
}

export interface StoredInboxThread {
  id: string;
  workspaceId: string;
  organizationId: string;
  contactId?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  channel: InboxChannel;
  externalThreadKey: string;
  replyToken: string;
  status: InboxThreadStatus;
  subject?: string;
  assignedUserId?: string;
  snoozedUntil?: Date;
  slaDueAt?: Date;
  slaBreached: boolean;
  lastMessageAt: Date;
  lastDirection: InboxDirection;
  unreadCount: number;
  messages: InboxMessageRecord[];
  createdAt: Date;
  updatedAt: Date;
}

export const SocialWebhookSchema = z.object({
  channel: InboxChannelSchema,
  accountExternalId: z.string().trim().min(1).max(256),
  externalThreadKey: z.string().trim().min(1).max(320),
  senderName: z.string().trim().max(160).optional(),
  senderEmail: z.string().trim().email().max(320).optional(),
  senderPhone: z.string().trim().max(40).optional(),
  subject: z.string().trim().max(500).optional(),
  body: z.string().trim().min(1).max(10000),
  mediaUrls: z.array(httpUrlSchema).max(10).default([]),
  externalMessageId: z.string().trim().min(1).max(320).optional(),
  receivedAt: z.string().datetime({ offset: true }).optional(),
});
export type SocialWebhookInput = z.infer<typeof SocialWebhookSchema>;

export const InboxAiDraftRequestSchema = z.object({
  subjectId: z.string().trim().min(1).max(128).optional(),
  toneHint: z.string().trim().min(1).max(120).optional(),
  instructions: z.string().trim().min(1).max(1000).optional(),
  preferredProvider: AiCopyProviderSchema.optional(),
  locale: z.string().trim().min(2).max(24).optional(),
});

export const ListInboxThreadsQuerySchema = z.object({
  channel: z.enum(INBOX_CHANNELS).optional(),
  status: z.enum(INBOX_THREAD_STATUSES).optional(),
  slaBreached: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const UpdateThreadStatusSchema = z.object({
  status: InboxThreadStatusSchema,
  snoozedUntil: z.coerce.date().optional(),
});

export interface PublicInboxMessage {
  id: string;
  direction: InboxDirection;
  channel: InboxChannel;
  body: string;
  subject?: string;
  mediaUrls: string[];
  isInternal: boolean;
  isAiGenerated: boolean;
  authorUserId?: string;
  authorName?: string;
  mentionedUserIds: string[];
  externalMessageId?: string;
  deliveryReceiptId?: string;
  deliveryStatus?: string;
  createdAt: string;
}

export interface PublicInboxThread {
  id: string;
  workspaceId: string;
  organizationId: string;
  contactId?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  channel: InboxChannel;
  externalThreadKey: string;
  replyToAddress: string;
  status: InboxThreadStatus;
  subject?: string;
  assignedUserId?: string;
  snoozedUntil?: string;
  slaDueAt?: string;
  slaBreached: boolean;
  lastMessageAt: string;
  lastDirection: InboxDirection;
  unreadCount: number;
  messages: PublicInboxMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface TeamInboxPushAlert {
  workspaceId: string;
  threadId: string;
  channel: InboxChannel;
  preview: string;
}

export type SocialReplyDispatcher = (input: {
  workspaceId: string;
  organizationId: string;
  channel: InboxChannel;
  externalThreadKey: string;
  body: string;
  mediaUrls: string[];
}) => Promise<{ externalMessageId: string }>;

export function isThreadSlaBreached(thread: StoredInboxThread, now: Date): boolean {
  if (thread.status !== 'OPEN' || thread.lastDirection !== 'inbound') return false;
  if (thread.slaBreached) return true;
  return Boolean(thread.slaDueAt && thread.slaDueAt.getTime() <= now.getTime());
}

export function toPublicInboxThread(
  thread: StoredInboxThread,
  options: { now?: Date; includeInternal?: boolean } = {}
): PublicInboxThread {
  const now = options.now ?? new Date();
  const includeInternal = options.includeInternal ?? true;
  const visibleMessages = includeInternal
    ? thread.messages
    : thread.messages.filter((m) => !m.isInternal);

  return {
    id: thread.id,
    workspaceId: thread.workspaceId,
    organizationId: thread.organizationId,
    ...(thread.contactId ? { contactId: thread.contactId } : {}),
    ...(thread.contactName ? { contactName: thread.contactName } : {}),
    ...(thread.contactEmail ? { contactEmail: thread.contactEmail } : {}),
    ...(thread.contactPhone ? { contactPhone: thread.contactPhone } : {}),
    channel: thread.channel,
    externalThreadKey: thread.externalThreadKey,
    replyToAddress: `reply+${thread.replyToken}@inbound.intelliviaai.com`,
    status: thread.status,
    ...(thread.subject ? { subject: thread.subject } : {}),
    ...(thread.assignedUserId ? { assignedUserId: thread.assignedUserId } : {}),
    ...(thread.snoozedUntil ? { snoozedUntil: thread.snoozedUntil.toISOString() } : {}),
    ...(thread.slaDueAt ? { slaDueAt: thread.slaDueAt.toISOString() } : {}),
    slaBreached: isThreadSlaBreached(thread, now),
    lastMessageAt: thread.lastMessageAt.toISOString(),
    lastDirection: thread.lastDirection,
    unreadCount: thread.unreadCount,
    messages: visibleMessages.map((m) => ({
      id: m.id,
      direction: m.direction,
      channel: m.channel,
      body: m.body,
      ...(m.subject ? { subject: m.subject } : {}),
      mediaUrls: [...m.mediaUrls],
      isInternal: m.isInternal,
      isAiGenerated: m.isAiGenerated,
      ...(m.authorUserId ? { authorUserId: m.authorUserId } : {}),
      ...(m.authorName ? { authorName: m.authorName } : {}),
      mentionedUserIds: [...m.mentionedUserIds],
      ...(m.externalMessageId ? { externalMessageId: m.externalMessageId } : {}),
      ...(m.deliveryReceiptId ? { deliveryReceiptId: m.deliveryReceiptId } : {}),
      ...(m.deliveryStatus ? { deliveryStatus: m.deliveryStatus } : {}),
      createdAt: m.createdAt.toISOString(),
    })),
    createdAt: thread.createdAt.toISOString(),
    updatedAt: thread.updatedAt.toISOString(),
  };
}

function safeCompareHex(expectedHex: string, candidateRaw: string): boolean {
  const candidateHex = candidateRaw.replace(/^sha256=/i, '').trim();
  if (!HEX_SHA256_REGEX.test(expectedHex) || !HEX_SHA256_REGEX.test(candidateHex)) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), 'hex');
  const b = Buffer.from(candidateHex.toLowerCase(), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

const DEFAULT_SVIX_TOLERANCE_SECONDS = 300;

function verifySvixSignature(
  rawBody: string,
  headers: Record<string, string | undefined>,
  secret: string,
  now: () => Date = () => new Date()
): boolean {
  const svixId = headers['svix-id'];
  const svixTs = headers['svix-timestamp'];
  const svixSig = headers['svix-signature'];
  if (!svixId || !svixTs || !svixSig || !/^\d+$/.test(svixTs)) return false;

  const tsSeconds = Number.parseInt(svixTs, 10);
  const nowSeconds = Math.floor(now().getTime() / 1000);
  if (!Number.isSafeInteger(tsSeconds) || Math.abs(nowSeconds - tsSeconds) > DEFAULT_SVIX_TOLERANCE_SECONDS) {
    return false;
  }

  const keyBytes = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice(6), 'base64')
    : Buffer.from(secret, 'utf8');
  const expectedB64 = createHmac('sha256', keyBytes)
    .update(`${svixId}.${svixTs}.${rawBody}`, 'utf8')
    .digest('base64');
  const expectedBuf = Buffer.from(expectedB64, 'utf8');

  return svixSig.split(/\s+/).some((part) => {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) return false;
    const sigBuf = Buffer.from(sig, 'utf8');
    return sigBuf.length === expectedBuf.length && timingSafeEqual(expectedBuf, sigBuf);
  });
}

export function verifyInboundEmailHmac(
  rawBody: string,
  headers: Record<string, string | undefined>,
  secret: string,
  now: () => Date = () => new Date()
): boolean {
  const hexHeader = headers['x-webhook-signature'] ?? headers['x-resend-signature'];
  if (hexHeader) {
    const expectedHex = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    return safeCompareHex(expectedHex, hexHeader);
  }
  return verifySvixSignature(rawBody, headers, secret, now);
}

export function verifyMetaHubHmac(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader) return false;
  const expectedHex = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return safeCompareHex(expectedHex, signatureHeader);
}

export function parseReplyToToken(toAddress: string): string | null {
  const match = REPLY_TO_REGEX.exec(toAddress.trim());
  return match ? match[1] : null;
}

export function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
