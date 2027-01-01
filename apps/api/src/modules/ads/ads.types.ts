import { z } from 'zod';
import type {
  AdCampaignStatus,
  AdCreativeInput,
  AdPlatform,
  AdTargetingInput,
  CampaignObjective,
  SocialProvider,
  SupportedCurrency,
  TargetCountry,
} from '@intellivia/shared';
import type { AdCampaignMetricsDoc } from '../../models/ad-campaign.model.js';

export class AdsError extends Error {
  public readonly statusCode: number;
  public readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = 'AdsError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export const PLATFORM_TO_SOCIAL_PROVIDERS: Record<AdPlatform, readonly SocialProvider[]> = {
  meta_ads: ['meta_fb', 'meta_ig'],
  google_ads: ['youtube'],
  linkedin_ads: ['linkedin'],
  tiktok_ads: ['tiktok'],
};

export const VALID_TOGGLE_TRANSITIONS: Record<AdCampaignStatus, readonly ('ACTIVE' | 'PAUSED')[]> = {
  DRAFT: [],
  LAUNCH_QUEUED: [],
  ACTIVE: ['PAUSED'],
  PAUSED: ['ACTIVE'],
  AUTO_PAUSED_CPA: ['ACTIVE', 'PAUSED'],
  COMPLETED: [],
  FAILED: [],
};

export const AdCampaignMetricsSchema = z.object({
  spendMinor: z.number().finite().min(0),
  impressions: z.number().finite().min(0),
  clicks: z.number().finite().min(0),
  conversions: z.number().finite().min(0),
  revenueMinor: z.number().finite().min(0),
  cpcMinor: z.number().finite().min(0),
  cpmMinor: z.number().finite().min(0),
  ctrPercent: z.number().finite().min(0),
  cplMinor: z.number().finite().min(0),
  roas: z.number().finite().min(0),
});

export type AdCampaignMetrics = AdCampaignMetricsDoc;

export interface StoredAdCampaign {
  id: string;
  workspaceId: string;
  organizationId: string;
  subjectId?: string;
  boostedSocialPostId?: string;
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
  latestMetrics: AdCampaignMetrics;
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredAdMetricsDaily {
  id: string;
  workspaceId: string;
  organizationId?: string;
  adCampaignId?: string;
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

export interface PublicAdCampaign {
  id: string;
  workspaceId: string;
  organizationId: string;
  subjectId?: string;
  boostedSocialPostId?: string;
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
  startAt?: string;
  endAt?: string;
  status: AdCampaignStatus;
  externalCampaignId?: string;
  externalAdSetId?: string;
  externalAdId?: string;
  pauseReason?: string;
  lastSyncError?: string;
  lastSyncedAt?: string;
  latestMetrics: AdCampaignMetrics;
  createdByUserId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicAdMetricsDaily {
  id: string;
  workspaceId: string;
  adCampaignId?: string;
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
}

export function toPublicAdCampaign(campaign: StoredAdCampaign): PublicAdCampaign {
  return {
    id: campaign.id,
    workspaceId: campaign.workspaceId,
    organizationId: campaign.organizationId,
    ...(campaign.subjectId ? { subjectId: campaign.subjectId } : {}),
    ...(campaign.boostedSocialPostId ? { boostedSocialPostId: campaign.boostedSocialPostId } : {}),
    ...(campaign.integrationId ? { integrationId: campaign.integrationId } : {}),
    platform: campaign.platform,
    name: campaign.name,
    objective: campaign.objective,
    currency: campaign.currency,
    dailyBudgetMinor: campaign.dailyBudgetMinor,
    ...(campaign.lifetimeBudgetMinor !== undefined
      ? { lifetimeBudgetMinor: campaign.lifetimeBudgetMinor }
      : {}),
    ...(campaign.maxCpaMinor !== undefined ? { maxCpaMinor: campaign.maxCpaMinor } : {}),
    targetCountries: [...campaign.targetCountries],
    targeting: {
      ...(campaign.targeting.ageMin !== undefined ? { ageMin: campaign.targeting.ageMin } : {}),
      ...(campaign.targeting.ageMax !== undefined ? { ageMax: campaign.targeting.ageMax } : {}),
      interests: [...(campaign.targeting.interests ?? [])],
      keywords: [...(campaign.targeting.keywords ?? [])],
      ...(campaign.targeting.lookalikeAudienceId
        ? { lookalikeAudienceId: campaign.targeting.lookalikeAudienceId }
        : {}),
    },
    creative: { ...campaign.creative },
    ...(campaign.startAt ? { startAt: campaign.startAt.toISOString() } : {}),
    ...(campaign.endAt ? { endAt: campaign.endAt.toISOString() } : {}),
    status: campaign.status,
    ...(campaign.externalCampaignId ? { externalCampaignId: campaign.externalCampaignId } : {}),
    ...(campaign.externalAdSetId ? { externalAdSetId: campaign.externalAdSetId } : {}),
    ...(campaign.externalAdId ? { externalAdId: campaign.externalAdId } : {}),
    ...(campaign.pauseReason ? { pauseReason: campaign.pauseReason } : {}),
    ...(campaign.lastSyncError ? { lastSyncError: campaign.lastSyncError } : {}),
    ...(campaign.lastSyncedAt ? { lastSyncedAt: campaign.lastSyncedAt.toISOString() } : {}),
    latestMetrics: { ...campaign.latestMetrics },
    ...(campaign.createdByUserId ? { createdByUserId: campaign.createdByUserId } : {}),
    createdAt: campaign.createdAt.toISOString(),
    updatedAt: campaign.updatedAt.toISOString(),
  };
}

export function toPublicDailyMetric(row: StoredAdMetricsDaily): PublicAdMetricsDaily {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    ...(row.adCampaignId ? { adCampaignId: row.adCampaignId } : {}),
    platform: row.platform,
    externalCampaignId: row.externalCampaignId,
    dateKey: row.dateKey,
    ...(row.currency ? { currency: row.currency } : {}),
    spendMinor: row.spendMinor,
    impressions: row.impressions,
    clicks: row.clicks,
    conversions: row.conversions,
    revenueMinor: row.revenueMinor,
    cpcMinor: row.cpcMinor,
    cpmMinor: row.cpmMinor,
    ctrPercent: row.ctrPercent,
    cplMinor: row.cplMinor,
    roas: row.roas,
  };
}

export function assertCampaignCrossFieldRules(input: {
  dailyBudgetMinor: number;
  lifetimeBudgetMinor?: number;
  targeting?: AdTargetingInput;
  startAt?: Date;
  endAt?: Date;
}): void {
  if (
    input.targeting &&
    input.targeting.ageMin !== undefined &&
    input.targeting.ageMax !== undefined &&
    input.targeting.ageMin > input.targeting.ageMax
  ) {
    throw new AdsError(
      400,
      'targeting.ageMax must be greater than or equal to targeting.ageMin',
      'VALIDATION_ERROR'
    );
  }
  if (input.startAt && input.endAt && input.endAt.getTime() <= input.startAt.getTime()) {
    throw new AdsError(400, 'endAt must be strictly after startAt', 'VALIDATION_ERROR');
  }
  if (
    input.lifetimeBudgetMinor !== undefined &&
    input.lifetimeBudgetMinor < input.dailyBudgetMinor
  ) {
    throw new AdsError(
      400,
      'lifetimeBudgetMinor must be greater than or equal to dailyBudgetMinor',
      'VALIDATION_ERROR'
    );
  }
}
