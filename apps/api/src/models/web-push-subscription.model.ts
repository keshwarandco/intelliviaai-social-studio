import mongoose, { type Model, type Types } from 'mongoose';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const WEB_PUSH_SUBSCRIPTION_STATUSES = ['ACTIVE', 'REVOKED', 'EXPIRED'] as const;
export type WebPushSubscriptionStatus = (typeof WEB_PUSH_SUBSCRIPTION_STATUSES)[number];

export interface WebPushKeysDoc {
  p256dh: string;
  auth: string;
}

export interface WebPushSubscriptionDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  endpoint: string;
  keys: WebPushKeysDoc;
  expirationTime?: number | null;
  funnelId?: Types.ObjectId;
  contactId?: Types.ObjectId;
  consentGranted: boolean;
  status: WebPushSubscriptionStatus;
  userAgent?: string;
  lastPushedAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

const webPushKeysSchema = new mongoose.Schema<WebPushKeysDoc>(
  {
    p256dh: { type: String, required: true, trim: true, maxlength: 512 },
    auth: { type: String, required: true, trim: true, maxlength: 256 },
  },
  { _id: false }
);

const webPushSubscriptionSchema = new mongoose.Schema<WebPushSubscriptionDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    endpoint: { type: String, required: true, trim: true, maxlength: 2048 },
    keys: { type: webPushKeysSchema, required: true },
    expirationTime: { type: Number, default: null },
    funnelId: { type: mongoose.Schema.Types.ObjectId, ref: 'FunnelPage' },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: 'Contact' },
    consentGranted: { type: Boolean, required: true, default: true },
    status: {
      type: String,
      enum: WEB_PUSH_SUBSCRIPTION_STATUSES,
      required: true,
      default: 'ACTIVE',
      index: true,
    },
    userAgent: { type: String, trim: true, maxlength: 512 },
    lastPushedAt: { type: Date },
    lastError: { type: String, trim: true, maxlength: 1000 },
  },
  {
    timestamps: true,
    collection: 'web_push_subscriptions',
  }
);

webPushSubscriptionSchema.plugin(tenantPlugin);
webPushSubscriptionSchema.index({ workspaceId: 1, endpoint: 1 }, { unique: true });
webPushSubscriptionSchema.index({ workspaceId: 1, contactId: 1, status: 1 });
webPushSubscriptionSchema.index({ workspaceId: 1, funnelId: 1, status: 1 });

export const WebPushSubscriptionModel: Model<WebPushSubscriptionDoc> =
  (mongoose.models.WebPushSubscription as Model<WebPushSubscriptionDoc> | undefined) ??
  mongoose.model<WebPushSubscriptionDoc>('WebPushSubscription', webPushSubscriptionSchema);
