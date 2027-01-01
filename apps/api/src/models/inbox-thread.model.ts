import { randomBytes } from 'node:crypto';
import mongoose, { type Model, type Types } from 'mongoose';
import {
  INBOX_CHANNELS,
  INBOX_THREAD_STATUSES,
  type InboxChannel,
  type InboxThreadStatus,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const INBOX_DIRECTIONS = ['inbound', 'outbound', 'internal'] as const;
export type InboxDirection = (typeof INBOX_DIRECTIONS)[number];

export const INBOX_MESSAGE_DELIVERY_STATUSES = [
  'QUEUED',
  'DEFERRED',
  'SENT',
  'FAILED',
  'RECEIVED',
] as const;
export type InboxMessageDeliveryStatus = (typeof INBOX_MESSAGE_DELIVERY_STATUSES)[number];

export interface InboxMessageDoc {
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

export interface InboxThreadDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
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
  messages: InboxMessageDoc[];
  createdAt: Date;
  updatedAt: Date;
}

export function generateInboxReplyToken(): string {
  return randomBytes(24).toString('hex');
}

const inboxMessageSchema = new mongoose.Schema<InboxMessageDoc>(
  {
    id: { type: String, required: true, trim: true, maxlength: 128 },
    direction: { type: String, enum: INBOX_DIRECTIONS, required: true },
    channel: { type: String, enum: INBOX_CHANNELS, required: true },
    body: { type: String, required: true, maxlength: 100000 },
    subject: { type: String, trim: true, maxlength: 500 },
    mediaUrls: { type: [String], required: true, default: [] },
    isInternal: { type: Boolean, required: true, default: false },
    isAiGenerated: { type: Boolean, required: true, default: false },
    authorUserId: { type: String, trim: true, maxlength: 128 },
    authorName: { type: String, trim: true, maxlength: 160 },
    mentionedUserIds: { type: [String], required: true, default: [] },
    externalMessageId: { type: String, trim: true, maxlength: 320 },
    deliveryReceiptId: { type: String, trim: true, maxlength: 128 },
    deliveryStatus: { type: String, enum: INBOX_MESSAGE_DELIVERY_STATUSES },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { _id: false }
);

const inboxThreadSchema = new mongoose.Schema<InboxThreadDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    contactId: { type: String, trim: true, maxlength: 128, index: true },
    contactName: { type: String, trim: true, maxlength: 160 },
    contactEmail: { type: String, lowercase: true, trim: true, maxlength: 320 },
    contactPhone: { type: String, trim: true, maxlength: 40 },
    channel: {
      type: String,
      enum: INBOX_CHANNELS,
      required: true,
      index: true,
    },
    externalThreadKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 320,
    },
    replyToken: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
      default: generateInboxReplyToken,
    },
    status: {
      type: String,
      enum: INBOX_THREAD_STATUSES,
      required: true,
      default: 'OPEN',
      index: true,
    },
    subject: { type: String, trim: true, maxlength: 500 },
    assignedUserId: { type: String, trim: true, maxlength: 128 },
    snoozedUntil: { type: Date },
    slaDueAt: { type: Date },
    slaBreached: { type: Boolean, required: true, default: false, index: true },
    lastMessageAt: { type: Date, required: true, default: () => new Date(), index: true },
    lastDirection: {
      type: String,
      enum: INBOX_DIRECTIONS,
      required: true,
      default: 'inbound',
    },
    unreadCount: { type: Number, required: true, default: 0, min: 0 },
    messages: { type: [inboxMessageSchema], required: true, default: [] },
  },
  {
    timestamps: true,
    collection: 'inbox_threads',
  }
);

inboxThreadSchema.plugin(tenantPlugin);
inboxThreadSchema.index({ replyToken: 1 }, { unique: true });
inboxThreadSchema.index({ workspaceId: 1, channel: 1, externalThreadKey: 1 }, { unique: true });
inboxThreadSchema.index({ workspaceId: 1, status: 1, lastMessageAt: -1 });
inboxThreadSchema.index({ workspaceId: 1, slaBreached: 1, slaDueAt: 1 });

export const InboxThreadModel: Model<InboxThreadDoc> =
  (mongoose.models.InboxThread as Model<InboxThreadDoc> | undefined) ??
  mongoose.model<InboxThreadDoc>('InboxThread', inboxThreadSchema);
