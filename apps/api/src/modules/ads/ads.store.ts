import mongoose from 'mongoose';
import type { AdCampaignStatus } from '@intellivia/shared';
import {
  AdCampaignModel,
  EMPTY_AD_CAMPAIGN_METRICS,
  type AdCampaignDoc,
} from '../../models/ad-campaign.model.js';
import {
  AdMetricsDailyModel,
  type AdMetricsDailyDoc,
} from '../../models/ad-metrics-daily.model.js';
import { isValidObjectIdValue } from '../../plugins/tenant-plugin.js';
import {
  AdsError,
  type AdCampaignMetrics,
  type StoredAdCampaign,
  type StoredAdMetricsDaily,
} from './ads.types.js';

export { AdsError };
export type { AdCampaignMetrics, StoredAdCampaign, StoredAdMetricsDaily };

export type CreateAdCampaignRecord = Omit<StoredAdCampaign, 'id' | 'createdAt' | 'updatedAt'>;
export type AdCampaignPatch = Partial<
  Omit<StoredAdCampaign, 'id' | 'workspaceId' | 'organizationId' | 'createdAt' | 'updatedAt'>
>;
export type UpsertAdMetricsDailyRecord = Omit<
  StoredAdMetricsDaily,
  'id' | 'createdAt' | 'updatedAt'
>;

export interface AdCampaignStore {
  listByWorkspace(workspaceId: string): Promise<StoredAdCampaign[]>;
  findById(workspaceId: string, campaignId: string): Promise<StoredAdCampaign | null>;
  create(input: CreateAdCampaignRecord): Promise<StoredAdCampaign>;
  updateById(
    workspaceId: string,
    campaignId: string,
    patch: AdCampaignPatch
  ): Promise<StoredAdCampaign | null>;
  updateByIdIfStatus(
    workspaceId: string,
    campaignId: string,
    expectedStatus: AdCampaignStatus,
    patch: AdCampaignPatch
  ): Promise<StoredAdCampaign | null>;
  listDailyMetrics(workspaceId: string, campaignId: string): Promise<StoredAdMetricsDaily[]>;
  upsertDailyMetrics(input: UpsertAdMetricsDailyRecord): Promise<StoredAdMetricsDaily>;
}

type LeanCampaign = AdCampaignDoc & { _id: { toHexString(): string } };
type LeanDaily = AdMetricsDailyDoc & { _id: { toHexString(): string } };

function cloneCampaign(campaign: StoredAdCampaign): StoredAdCampaign {
  return {
    ...campaign,
    targetCountries: [...campaign.targetCountries],
    targeting: {
      ...campaign.targeting,
      interests: [...(campaign.targeting.interests ?? [])],
      keywords: [...(campaign.targeting.keywords ?? [])],
    },
    creative: { ...campaign.creative },
    latestMetrics: { ...campaign.latestMetrics },
  };
}

function mapMongoCampaign(doc: LeanCampaign): StoredAdCampaign {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId.toHexString(),
    subjectId: doc.subjectId?.toHexString(),
    boostedSocialPostId: doc.boostedSocialPostId?.toHexString(),
    integrationId: doc.integrationId,
    platform: doc.platform,
    name: doc.name,
    objective: doc.objective,
    currency: doc.currency,
    dailyBudgetMinor: doc.dailyBudgetMinor,
    lifetimeBudgetMinor: doc.lifetimeBudgetMinor,
    maxCpaMinor: doc.maxCpaMinor,
    targetCountries: [...(doc.targetCountries ?? [])],
    targeting: {
      ageMin: doc.targeting?.ageMin,
      ageMax: doc.targeting?.ageMax,
      interests: [...(doc.targeting?.interests ?? [])],
      keywords: [...(doc.targeting?.keywords ?? [])],
      lookalikeAudienceId: doc.targeting?.lookalikeAudienceId,
    },
    creative: { ...doc.creative },
    startAt: doc.startAt,
    endAt: doc.endAt,
    status: doc.status,
    externalCampaignId: doc.externalCampaignId,
    externalAdSetId: doc.externalAdSetId,
    externalAdId: doc.externalAdId,
    pauseReason: doc.pauseReason,
    lastSyncError: doc.lastSyncError,
    lastSyncedAt: doc.lastSyncedAt,
    latestMetrics: { ...EMPTY_AD_CAMPAIGN_METRICS, ...(doc.latestMetrics ?? {}) },
    createdByUserId: doc.createdByUserId?.toHexString(),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapMongoDaily(doc: LeanDaily): StoredAdMetricsDaily {
  return {
    id: doc._id.toHexString(),
    workspaceId: doc.workspaceId.toHexString(),
    organizationId: doc.organizationId?.toHexString(),
    adCampaignId: doc.adCampaignId?.toHexString(),
    platform: doc.platform,
    externalCampaignId: doc.externalCampaignId,
    dateKey: doc.dateKey,
    currency: doc.currency,
    spendMinor: doc.spendMinor,
    impressions: doc.impressions,
    clicks: doc.clicks,
    conversions: doc.conversions,
    revenueMinor: doc.revenueMinor,
    cpcMinor: doc.cpcMinor,
    cpmMinor: doc.cpmMinor,
    ctrPercent: doc.ctrPercent,
    cplMinor: doc.cplMinor,
    roas: doc.roas,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function buildUpdateOperators(patch: AdCampaignPatch): mongoose.UpdateQuery<AdCampaignDoc> {
  const setFields: Record<string, unknown> = {};
  const unsetFields: Record<string, 1> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      unsetFields[key] = 1;
    } else {
      setFields[key] = value;
    }
  }
  const update: mongoose.UpdateQuery<AdCampaignDoc> = {};
  if (Object.keys(setFields).length > 0) {
    update.$set = setFields;
  }
  if (Object.keys(unsetFields).length > 0) {
    update.$unset = unsetFields;
  }
  return update;
}

export class MongoAdsStore implements AdCampaignStore {
  async listByWorkspace(workspaceId: string): Promise<StoredAdCampaign[]> {
    if (!isValidObjectIdValue(workspaceId)) return [];
    const docs = await AdCampaignModel.find({ workspaceId }).sort({ createdAt: -1 }).lean();
    return docs.map((d) => mapMongoCampaign(d));
  }

  async findById(workspaceId: string, campaignId: string): Promise<StoredAdCampaign | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(campaignId)) return null;
    const doc = await AdCampaignModel.findOne({ workspaceId, _id: campaignId }).lean();
    return doc ? mapMongoCampaign(doc) : null;
  }

  async create(input: CreateAdCampaignRecord): Promise<StoredAdCampaign> {
    if (input.subjectId !== undefined && !isValidObjectIdValue(input.subjectId)) {
      throw new AdsError(400, 'Invalid subjectId', 'VALIDATION_ERROR');
    }
    if (
      input.boostedSocialPostId !== undefined &&
      !isValidObjectIdValue(input.boostedSocialPostId)
    ) {
      throw new AdsError(400, 'Invalid boostedSocialPostId', 'VALIDATION_ERROR');
    }
    if (input.createdByUserId !== undefined && !isValidObjectIdValue(input.createdByUserId)) {
      throw new AdsError(400, 'Invalid createdByUserId', 'VALIDATION_ERROR');
    }
    const created = await AdCampaignModel.create({
      ...input,
      ...(input.subjectId ? { subjectId: input.subjectId } : {}),
      ...(input.boostedSocialPostId ? { boostedSocialPostId: input.boostedSocialPostId } : {}),
      ...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
    });
    return mapMongoCampaign(created.toObject() as LeanCampaign);
  }

  async updateById(
    workspaceId: string,
    campaignId: string,
    patch: AdCampaignPatch
  ): Promise<StoredAdCampaign | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(campaignId)) return null;
    const updated = await AdCampaignModel.findOneAndUpdate(
      { workspaceId, _id: campaignId },
      buildUpdateOperators(patch),
      { new: true }
    ).lean();
    return updated ? mapMongoCampaign(updated) : null;
  }

  async updateByIdIfStatus(
    workspaceId: string,
    campaignId: string,
    expectedStatus: AdCampaignStatus,
    patch: AdCampaignPatch
  ): Promise<StoredAdCampaign | null> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(campaignId)) return null;
    const updated = await AdCampaignModel.findOneAndUpdate(
      { workspaceId, _id: campaignId, status: expectedStatus },
      buildUpdateOperators(patch),
      { new: true }
    ).lean();
    return updated ? mapMongoCampaign(updated) : null;
  }

  async listDailyMetrics(workspaceId: string, campaignId: string): Promise<StoredAdMetricsDaily[]> {
    if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(campaignId)) return [];
    const docs = await AdMetricsDailyModel.find({
      workspaceId,
      adCampaignId: campaignId,
    })
      .sort({ dateKey: -1 })
      .lean();
    return docs.map((d) => mapMongoDaily(d));
  }

  async upsertDailyMetrics(input: UpsertAdMetricsDailyRecord): Promise<StoredAdMetricsDaily> {
    const updated = await AdMetricsDailyModel.findOneAndUpdate(
      {
        workspaceId: input.workspaceId,
        platform: input.platform,
        externalCampaignId: input.externalCampaignId,
        dateKey: input.dateKey,
      },
      { $set: input },
      { upsert: true, new: true }
    ).lean();
    if (!updated) {
      throw new AdsError(500, 'Failed to persist daily ad metrics');
    }
    return mapMongoDaily(updated);
  }
}

export class InMemoryAdsStore implements AdCampaignStore {
  private readonly campaigns = new Map<string, StoredAdCampaign>();
  private readonly daily = new Map<string, StoredAdMetricsDaily>();

  async listByWorkspace(workspaceId: string): Promise<StoredAdCampaign[]> {
    return [...this.campaigns.values()]
      .filter((c) => c.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(cloneCampaign);
  }

  async findById(workspaceId: string, campaignId: string): Promise<StoredAdCampaign | null> {
    const found = this.campaigns.get(campaignId);
    if (!found || found.workspaceId !== workspaceId) return null;
    return cloneCampaign(found);
  }

  async create(input: CreateAdCampaignRecord): Promise<StoredAdCampaign> {
    const id = new mongoose.Types.ObjectId().toHexString();
    const now = new Date();
    const stored: StoredAdCampaign = cloneCampaign({
      ...input,
      id,
      createdAt: now,
      updatedAt: now,
    });
    this.campaigns.set(id, stored);
    return cloneCampaign(stored);
  }

  async updateById(
    workspaceId: string,
    campaignId: string,
    patch: AdCampaignPatch
  ): Promise<StoredAdCampaign | null> {
    const existing = this.campaigns.get(campaignId);
    if (!existing || existing.workspaceId !== workspaceId) return null;
    const updated: StoredAdCampaign = cloneCampaign({
      ...existing,
      ...patch,
      latestMetrics: patch.latestMetrics ? { ...patch.latestMetrics } : { ...existing.latestMetrics },
      updatedAt: new Date(),
    });
    if ('pauseReason' in patch && patch.pauseReason === undefined) {
      delete updated.pauseReason;
    }
    this.campaigns.set(campaignId, updated);
    return cloneCampaign(updated);
  }

  async updateByIdIfStatus(
    workspaceId: string,
    campaignId: string,
    expectedStatus: AdCampaignStatus,
    patch: AdCampaignPatch
  ): Promise<StoredAdCampaign | null> {
    const existing = this.campaigns.get(campaignId);
    if (!existing || existing.workspaceId !== workspaceId || existing.status !== expectedStatus) {
      return null;
    }
    return this.updateById(workspaceId, campaignId, patch);
  }

  async listDailyMetrics(workspaceId: string, campaignId: string): Promise<StoredAdMetricsDaily[]> {
    return [...this.daily.values()]
      .filter((row) => row.workspaceId === workspaceId && row.adCampaignId === campaignId)
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
      .map((row) => ({ ...row }));
  }

  async upsertDailyMetrics(input: UpsertAdMetricsDailyRecord): Promise<StoredAdMetricsDaily> {
    const key = `${input.workspaceId}:${input.platform}:${input.externalCampaignId}:${input.dateKey}`;
    const existing = this.daily.get(key);
    const now = new Date();
    const record: StoredAdMetricsDaily = {
      ...input,
      id: existing?.id ?? new mongoose.Types.ObjectId().toHexString(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.daily.set(key, record);
    return { ...record };
  }
}
