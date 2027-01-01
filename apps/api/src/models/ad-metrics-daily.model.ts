import mongoose, { type Model, type Types } from 'mongoose';
import {
  AD_PLATFORMS,
  SUPPORTED_CURRENCIES,
  type AdPlatform,
  type SupportedCurrency,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export interface AdMetricsDailyDoc {
  workspaceId: Types.ObjectId;
  organizationId?: Types.ObjectId;
  adCampaignId?: Types.ObjectId;
  platform: AdPlatform;
  externalCampaignId: string;
  dateKey: string;
  currency?: SupportedCurrency;
  spendMinor: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenueMinor: number;
  cpcMinor: number;
  cpmMinor: number;
  ctrPercent: number;
  cplMinor: number;
  roas: number;
  createdAt: Date;
  updatedAt: Date;
}

const adMetricsDailySchema = new mongoose.Schema<AdMetricsDailyDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      index: true,
      immutable: true,
    },
    adCampaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AdCampaign',
      index: true,
    },
    platform: {
      type: String,
      enum: AD_PLATFORMS,
      required: true,
    },
    externalCampaignId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 256,
    },
    dateKey: {
      type: String,
      required: true,
      trim: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
    },
    spendMinor: { type: Number, required: true, default: 0, min: 0 },
    impressions: { type: Number, required: true, default: 0, min: 0 },
    clicks: { type: Number, required: true, default: 0, min: 0 },
    conversions: { type: Number, required: true, default: 0, min: 0 },
    revenueMinor: { type: Number, required: true, default: 0, min: 0 },
    cpcMinor: { type: Number, required: true, default: 0, min: 0 },
    cpmMinor: { type: Number, required: true, default: 0, min: 0 },
    ctrPercent: { type: Number, required: true, default: 0, min: 0 },
    cplMinor: { type: Number, required: true, default: 0, min: 0 },
    roas: { type: Number, required: true, default: 0, min: 0 },
  },
  {
    timestamps: true,
    collection: 'ad_metrics_daily',
  }
);

adMetricsDailySchema.plugin(tenantPlugin);
adMetricsDailySchema.index(
  { workspaceId: 1, platform: 1, externalCampaignId: 1, dateKey: 1 },
  { unique: true }
);
adMetricsDailySchema.index({ workspaceId: 1, adCampaignId: 1, dateKey: -1 });

export const AdMetricsDailyModel: Model<AdMetricsDailyDoc> =
  (mongoose.models.AdMetricsDaily as Model<AdMetricsDailyDoc> | undefined) ??
  mongoose.model<AdMetricsDailyDoc>('AdMetricsDaily', adMetricsDailySchema);
