import mongoose, { type Model, type Types } from 'mongoose';
import {
  CAPI_DESTINATIONS,
  CONVERSION_SOURCES,
  SUPPORTED_CURRENCIES,
  type CapiDestination,
  type ConversionSource,
  type SupportedCurrency,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const CONVERSION_DISPATCH_STATUSES = [
  'queued',
  'skipped_no_destination',
  'dispatched',
  'failed',
] as const;
export type ConversionDispatchStatus = (typeof CONVERSION_DISPATCH_STATUSES)[number];

export interface HashedUserDataDoc {
  em?: string;
  ph?: string;
  fn?: string;
  ln?: string;
  country?: string;
}

export interface ConversionEventDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  idempotencyKey: string;
  source: ConversionSource;
  eventName: string;
  eventTimeUnix: number;
  valueMinor?: number;
  currency?: SupportedCurrency;
  contactId?: Types.ObjectId;
  adCampaignId?: Types.ObjectId;
  hashedUserData: HashedUserDataDoc;
  fbp?: string;
  fbc?: string;
  gclid?: string;
  eventSourceUrl?: string;
  destinations: CapiDestination[];
  dispatchStatus: ConversionDispatchStatus;
  createdByUserId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

const hashedUserDataSchema = new mongoose.Schema<HashedUserDataDoc>(
  {
    em: { type: String, match: SHA256_HEX_REGEX },
    ph: { type: String, match: SHA256_HEX_REGEX },
    fn: { type: String, match: SHA256_HEX_REGEX },
    ln: { type: String, match: SHA256_HEX_REGEX },
    country: { type: String, match: SHA256_HEX_REGEX },
  },
  { _id: false }
);

const conversionEventSchema = new mongoose.Schema<ConversionEventDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 256,
    },
    source: {
      type: String,
      enum: CONVERSION_SOURCES,
      required: true,
      default: 'api',
    },
    eventName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    eventTimeUnix: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: 'eventTimeUnix must be an integer',
      },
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
    contactId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Contact',
    },
    adCampaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AdCampaign',
    },
    hashedUserData: {
      type: hashedUserDataSchema,
      required: true,
      default: () => ({}),
    },
    fbp: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    fbc: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    gclid: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    eventSourceUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
    },
    destinations: {
      type: [String],
      enum: CAPI_DESTINATIONS,
      required: true,
      default: [],
    },
    dispatchStatus: {
      type: String,
      enum: CONVERSION_DISPATCH_STATUSES,
      required: true,
      default: 'queued',
      index: true,
    },
    createdByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
    collection: 'conversion_events',
  }
);

conversionEventSchema.pre('validate', function (next) {
  if (this.valueMinor !== undefined && !this.currency) {
    this.invalidate('currency', 'currency is required when valueMinor is provided');
  }
  next();
});

conversionEventSchema.plugin(tenantPlugin);
conversionEventSchema.index({ workspaceId: 1, idempotencyKey: 1 }, { unique: true });
conversionEventSchema.index({ workspaceId: 1, createdAt: -1 });
conversionEventSchema.index({ workspaceId: 1, adCampaignId: 1, createdAt: -1 });

export const ConversionEventModel: Model<ConversionEventDoc> =
  (mongoose.models.ConversionEvent as Model<ConversionEventDoc> | undefined) ??
  mongoose.model<ConversionEventDoc>('ConversionEvent', conversionEventSchema);
