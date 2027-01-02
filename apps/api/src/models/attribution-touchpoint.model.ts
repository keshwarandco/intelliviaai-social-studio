import mongoose, { type Model, type Types } from 'mongoose';
import { SUPPORTED_CURRENCIES, type SupportedCurrency } from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const ATTRIBUTION_TOUCHPOINT_TYPES = [
  'ad_click',
  'organic_search',
  'social_click',
  'email_click',
  'sms_click',
  'whatsapp_click',
  'short_link_click',
  'funnel_submit',
  'funnel_booking',
  'conversion',
  'referral',
  'page_view',
  'other',
] as const;
export type AttributionTouchpointType = (typeof ATTRIBUTION_TOUCHPOINT_TYPES)[number];

export interface AttributionTouchpointDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  touchpointType: AttributionTouchpointType;
  channel: string;
  isPaid: boolean;
  occurredAt: Date;
  contactId?: Types.ObjectId;
  anonymousId?: string;
  funnelId?: Types.ObjectId;
  shortLinkId?: Types.ObjectId;
  shortCode?: string;
  adCampaignId?: Types.ObjectId;
  conversionEventId?: Types.ObjectId;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  valueMinor?: number;
  currency?: SupportedCurrency;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
  createdByUserId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const attributionTouchpointSchema = new mongoose.Schema<AttributionTouchpointDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    touchpointType: {
      type: String,
      enum: ATTRIBUTION_TOUCHPOINT_TYPES,
      required: true,
      default: 'other',
      index: true,
    },
    channel: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 64,
      index: true,
    },
    isPaid: {
      type: Boolean,
      required: true,
      default: false,
      index: true,
    },
    occurredAt: {
      type: Date,
      required: true,
      index: true,
    },
    contactId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Contact',
    },
    anonymousId: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    funnelId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FunnelPage',
    },
    shortLinkId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ShortLink',
    },
    shortCode: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    adCampaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AdCampaign',
    },
    conversionEventId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ConversionEvent',
    },
    utmSource: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    utmMedium: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    utmCampaign: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    utmTerm: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    utmContent: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    valueMinor: {
      type: Number,
      min: 0,
      validate: {
        validator: (value: number | undefined) => value === undefined || Number.isInteger(value),
        message: 'valueMinor must be an integer',
      },
    },
    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
    },
    createdByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
    collection: 'attribution_touchpoints',
  }
);

attributionTouchpointSchema.pre('validate', function (next) {
  if (this.valueMinor !== undefined && !this.currency) {
    this.invalidate('currency', 'currency is required when valueMinor is provided');
  }
  next();
});

attributionTouchpointSchema.plugin(tenantPlugin);
attributionTouchpointSchema.index({ workspaceId: 1, occurredAt: -1 });
attributionTouchpointSchema.index({ workspaceId: 1, contactId: 1, occurredAt: 1 });
attributionTouchpointSchema.index({ workspaceId: 1, adCampaignId: 1, occurredAt: -1 });
attributionTouchpointSchema.index({ workspaceId: 1, channel: 1, occurredAt: -1 });
attributionTouchpointSchema.index({ workspaceId: 1, conversionEventId: 1 });
attributionTouchpointSchema.index(
  { workspaceId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  }
);

export const AttributionTouchpointModel: Model<AttributionTouchpointDoc> =
  (mongoose.models.AttributionTouchpoint as Model<AttributionTouchpointDoc> | undefined) ??
  mongoose.model<AttributionTouchpointDoc>('AttributionTouchpoint', attributionTouchpointSchema);
