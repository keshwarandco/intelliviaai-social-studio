import mongoose, { type Model, type Types } from 'mongoose';
import {
  AD_CAMPAIGN_STATUSES,
  AD_PLATFORMS,
  CAMPAIGN_OBJECTIVES,
  SUPPORTED_CURRENCIES,
  TARGET_COUNTRIES,
  type AdCampaignStatus,
  type AdCreativeInput,
  type AdPlatform,
  type AdTargetingInput,
  type CampaignObjective,
  type SupportedCurrency,
  type TargetCountry,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export interface AdCampaignMetricsDoc {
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
}

export const EMPTY_AD_CAMPAIGN_METRICS: AdCampaignMetricsDoc = {
  spendMinor: 0,
  impressions: 0,
  clicks: 0,
  conversions: 0,
  revenueMinor: 0,
  cpcMinor: 0,
  cpmMinor: 0,
  ctrPercent: 0,
  cplMinor: 0,
  roas: 0,
};

export interface AdCampaignDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  subjectId?: Types.ObjectId;
  boostedSocialPostId?: Types.ObjectId;
  integrationId?: string;
  platform: AdPlatform;
  name: string;
  objective: CampaignObjective;
  currency: SupportedCurrency;
  dailyBudgetMinor: number;
  lifetimeBudgetMinor?: number;
  maxCpaMinor?: number;
  targetCountries: TargetCountry[];
  targeting: AdTargetingInput;
  creative: AdCreativeInput;
  startAt?: Date;
  endAt?: Date;
  status: AdCampaignStatus;
  externalCampaignId?: string;
  externalAdSetId?: string;
  externalAdId?: string;
  pauseReason?: string;
  lastSyncError?: string;
  lastSyncedAt?: Date;
  latestMetrics: AdCampaignMetricsDoc;
  createdByUserId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const adTargetingSchema = new mongoose.Schema<AdTargetingInput>(
  {
    ageMin: { type: Number, min: 13, max: 65 },
    ageMax: { type: Number, min: 18, max: 65 },
    interests: { type: [String], required: true, default: [] },
    keywords: { type: [String], required: true, default: [] },
    lookalikeAudienceId: { type: String, trim: true, maxlength: 160 },
  },
  { _id: false }
);

const adCreativeSchema = new mongoose.Schema<AdCreativeInput>(
  {
    headline: { type: String, trim: true, maxlength: 160 },
    primaryText: { type: String, trim: true, maxlength: 2000 },
    description: { type: String, trim: true, maxlength: 500 },
    mediaUrl: { type: String, trim: true, maxlength: 2048 },
    callToAction: { type: String, trim: true, maxlength: 60 },
    landingUrl: { type: String, trim: true, maxlength: 2048 },
  },
  { _id: false }
);

const adCampaignMetricsSchema = new mongoose.Schema<AdCampaignMetricsDoc>(
  {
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
  { _id: false }
);

const adCampaignSchema = new mongoose.Schema<AdCampaignDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    subjectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MarketingSubject',
    },
    boostedSocialPostId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SocialPost',
      index: true,
    },
    integrationId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
    platform: {
      type: String,
      enum: AD_PLATFORMS,
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    objective: {
      type: String,
      enum: CAMPAIGN_OBJECTIVES,
      required: true,
    },
    currency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      required: true,
    },
    dailyBudgetMinor: {
      type: Number,
      required: true,
      min: 1,
    },
    lifetimeBudgetMinor: {
      type: Number,
      min: 1,
    },
    maxCpaMinor: {
      type: Number,
      min: 1,
    },
    targetCountries: {
      type: [String],
      enum: TARGET_COUNTRIES,
      required: true,
      validate: {
        validator: (value: TargetCountry[]) => Array.isArray(value) && value.length > 0,
        message: 'At least one target country is required',
      },
    },
    targeting: {
      type: adTargetingSchema,
      required: true,
      default: () => ({ interests: [], keywords: [] }),
    },
    creative: {
      type: adCreativeSchema,
      required: true,
      default: () => ({}),
    },
    startAt: {
      type: Date,
    },
    endAt: {
      type: Date,
    },
    status: {
      type: String,
      enum: AD_CAMPAIGN_STATUSES,
      required: true,
      default: 'DRAFT',
      index: true,
    },
    externalCampaignId: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    externalAdSetId: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    externalAdId: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    pauseReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    lastSyncError: {
      type: String,
      maxlength: 2000,
    },
    lastSyncedAt: {
      type: Date,
    },
    latestMetrics: {
      type: adCampaignMetricsSchema,
      required: true,
      default: () => ({ ...EMPTY_AD_CAMPAIGN_METRICS }),
    },
    createdByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
    collection: 'ad_campaigns',
  }
);

adCampaignSchema.pre('validate', function (next) {
  if (
    this.targeting &&
    typeof this.targeting.ageMin === 'number' &&
    typeof this.targeting.ageMax === 'number' &&
    this.targeting.ageMin > this.targeting.ageMax
  ) {
    this.invalidate('targeting.ageMax', 'ageMax must be greater than or equal to ageMin');
  }
  if (this.startAt && this.endAt && this.endAt.getTime() <= this.startAt.getTime()) {
    this.invalidate('endAt', 'endAt must be strictly after startAt');
  }
  if (
    typeof this.lifetimeBudgetMinor === 'number' &&
    typeof this.dailyBudgetMinor === 'number' &&
    this.lifetimeBudgetMinor < this.dailyBudgetMinor
  ) {
    this.invalidate(
      'lifetimeBudgetMinor',
      'lifetimeBudgetMinor must be greater than or equal to dailyBudgetMinor'
    );
  }
  next();
});

adCampaignSchema.plugin(tenantPlugin);
adCampaignSchema.index({ workspaceId: 1, status: 1, updatedAt: -1 });
adCampaignSchema.index(
  { workspaceId: 1, platform: 1, externalCampaignId: 1 },
  { partialFilterExpression: { externalCampaignId: { $type: 'string' } } }
);
adCampaignSchema.index({ workspaceId: 1, createdAt: -1 });

export const AdCampaignModel: Model<AdCampaignDoc> =
  (mongoose.models.AdCampaign as Model<AdCampaignDoc> | undefined) ??
  mongoose.model<AdCampaignDoc>('AdCampaign', adCampaignSchema);
