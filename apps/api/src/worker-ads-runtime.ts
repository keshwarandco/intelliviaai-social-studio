import { Types } from 'mongoose';
import type {
  AdPlatform,
  CapiDestination,
  CampaignObjective,
  SupportedCurrency,
  TargetCountry,
} from '@intellivia/shared';
import { AdCampaignModel } from './models/ad-campaign.model.js';
import { AdMetricsDailyModel } from './models/ad-metrics-daily.model.js';
import {
  ConversionEventModel,
  type HashedUserDataDoc,
} from './models/conversion-event.model.js';
import { enqueueOutboxEvent } from './models/outbox-event.model.js';
import {
  INTEGRATION_PROVIDERS,
  type IntegrationProvider,
} from './models/workspace-integration.model.js';
import { AdsService } from './modules/ads/ads.service.js';
import { MongoAdsStore } from './modules/ads/ads.store.js';
import {
  IntegrationError,
  IntegrationsService,
} from './modules/integrations/integrations.service.js';
import { MongoSocialPostStore } from './modules/social/social-post.store.js';
import {
  isValidObjectIdValue,
  runWithSystemTenantBypass,
} from './plugins/tenant-plugin.js';

export interface WorkerAdsDispatchOutcome {
  status: 'ACTIVE' | 'PAUSED' | 'FAILED';
  externalCampaignId?: string;
  externalAdSetId?: string;
  externalAdId?: string;
  lastSyncError?: string;
}

export interface WorkerDailyMetricsCore {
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

export interface WorkerDailyMetricInput extends WorkerDailyMetricsCore {
  workspaceId: string;
  adCampaignId: string;
  platform: AdPlatform;
  externalCampaignId: string;
  currency: SupportedCurrency;
  dateKey: string;
}

export interface WorkerAdsRepo {
  loadCampaign: (workspaceId: string, campaignId: string) => Promise<{
    id: string;
    workspaceId: string;
    platform: AdPlatform;
    integrationId?: string;
    name: string;
    objective: CampaignObjective;
    currency: SupportedCurrency;
    dailyBudgetMinor: number;
    targetCountries: TargetCountry[];
    status: string;
    externalCampaignId?: string;
  } | null>;
  resolveAdCredentials: (workspaceId: string, platform: AdPlatform, integrationId?: string) => Promise<Record<string, string> | null>;
  saveOutcome: (workspaceId: string, campaignId: string, outcome: WorkerAdsDispatchOutcome) => Promise<void>;
  listActiveCampaigns: (workspaceId?: string) => Promise<Array<{
    id: string;
    workspaceId: string;
    platform: AdPlatform;
    integrationId?: string;
    externalCampaignId?: string;
    currency: SupportedCurrency;
    dailyBudgetMinor: number;
    maxCpaMinor?: number;
    status: string;
  }>>;
  upsertDailyMetrics: (metric: WorkerDailyMetricInput) => Promise<void>;
  evaluateAutoPause: (workspaceId: string, campaignId: string, metrics: WorkerDailyMetricsCore) => Promise<{ paused: boolean }>;
  enqueuePauseFallback?: (campaign: { id: string; workspaceId: string; platform: AdPlatform; integrationId?: string; externalCampaignId?: string }) => Promise<void>;
}

export interface CapiTargetResolveHint {
  integrationId?: string;
  pixelId?: string;
  customerId?: string;
  conversionActionId?: string;
}

export interface WorkerConversionsRepo {
  loadConversion: (workspaceId: string, conversionId: string) => Promise<{
    id: string;
    workspaceId: string;
    idempotencyKey: string;
    eventName: string;
    eventTimeUnix: number;
    valueMinor?: number;
    currency?: string;
    fbp?: string;
    fbc?: string;
    gclid?: string;
    eventSourceUrl?: string;
    hashedUserData: HashedUserDataDoc;
    destinations?: CapiDestination[];
  } | null>;
  resolveTargetCredentials: (
    workspaceId: string,
    provider: 'meta_ads' | 'google_ads',
    target?: CapiTargetResolveHint
  ) => Promise<Record<string, string> | null>;
  saveDeliveryOutcome: (
    workspaceId: string,
    conversionId: string,
    update: {
      status: 'sent' | 'failed';
      deliveredTargets: CapiDestination[];
      metaTraceId?: string;
      errorMessage?: string;
    }
  ) => Promise<void>;
}

/**
 * Builds workspace-scoped MongoDB repositories and auto-pause evaluators for Phase 2
 * worker queues (`ads-dispatch`, `ads-sync`, and `capi-dispatch`).
 */
export function createAdsWorkerRuntimeDeps(options: {
  integrationsService: IntegrationsService;
  rawEnv?: Record<string, string | undefined>;
}): {
  adsRepo: WorkerAdsRepo;
  conversionsRepo: WorkerConversionsRepo;
} {
  const { integrationsService, rawEnv } = options;
  const adsService = new AdsService({
    store: new MongoAdsStore(),
    socialPostStore: new MongoSocialPostStore(),
    integrationsService,
    enqueueOutbox: (input) => enqueueOutboxEvent(input),
  });

  const resolveAdCredentials = async (
    workspaceId: string,
    platform: AdPlatform | 'meta_ads' | 'google_ads',
    integrationId?: string
  ): Promise<Record<string, string> | null> => {
    if (!isValidObjectIdValue(workspaceId)) return null;
    if (integrationId && isValidObjectIdValue(integrationId)) {
      try {
        return (
          await integrationsService.resolveCredentialsByIntegrationId(workspaceId, integrationId, {
            allowPlatformFallback: false,
          })
        ).secrets;
      } catch (err) {
        if (err instanceof IntegrationError && err.statusCode === 404) return null;
        throw err;
      }
    }
    if (!(INTEGRATION_PROVIDERS as readonly string[]).includes(platform)) return null;
    try {
      return (
        await integrationsService.resolveProviderCredentials(
          workspaceId,
          platform as IntegrationProvider,
          { allowPlatformFallback: false }
        )
      ).secrets;
    } catch (err) {
      if (err instanceof IntegrationError && err.statusCode === 404) return null;
      throw err;
    }
  };

  const adsRepo: WorkerAdsRepo = {
    async loadCampaign(workspaceId, campaignId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(campaignId)) return null;
      const doc = await AdCampaignModel.findOne({ workspaceId, _id: campaignId }).lean();
      if (!doc) return null;
      return {
        id: doc._id.toHexString(),
        workspaceId: doc.workspaceId.toHexString(),
        platform: doc.platform,
        ...(doc.integrationId ? { integrationId: doc.integrationId } : {}),
        name: doc.name,
        objective: doc.objective,
        currency: doc.currency,
        dailyBudgetMinor: doc.dailyBudgetMinor,
        targetCountries: doc.targetCountries,
        status: doc.status,
        ...(doc.externalCampaignId ? { externalCampaignId: doc.externalCampaignId } : {}),
      };
    },
    resolveAdCredentials,
    async saveOutcome(workspaceId, campaignId, outcome) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(campaignId)) return;
      const setFields: Record<string, unknown> = { status: outcome.status };
      if (outcome.externalCampaignId !== undefined) setFields.externalCampaignId = outcome.externalCampaignId;
      if (outcome.externalAdSetId !== undefined) setFields.externalAdSetId = outcome.externalAdSetId;
      if (outcome.externalAdId !== undefined) setFields.externalAdId = outcome.externalAdId;
      if (outcome.lastSyncError !== undefined) setFields.lastSyncError = outcome.lastSyncError.slice(0, 2000);
      await AdCampaignModel.updateOne(
        { workspaceId, _id: campaignId },
        { $set: setFields, ...(outcome.status !== 'FAILED' ? { $unset: { lastSyncError: 1 } } : {}) }
      );
    },
    async listActiveCampaigns(workspaceId) {
      const filter = {
        status: 'ACTIVE',
        externalCampaignId: { $exists: true, $ne: '' },
      };
      const docs = workspaceId
        ? isValidObjectIdValue(workspaceId)
          ? await AdCampaignModel.find({ ...filter, workspaceId }).lean()
          : []
        : await runWithSystemTenantBypass('worker:ads-sync-poll', () =>
            AdCampaignModel.find(filter).lean()
          );
      return docs.map((doc) => ({
        id: doc._id.toHexString(),
        workspaceId: doc.workspaceId.toHexString(),
        platform: doc.platform,
        ...(doc.integrationId ? { integrationId: doc.integrationId } : {}),
        ...(doc.externalCampaignId ? { externalCampaignId: doc.externalCampaignId } : {}),
        currency: doc.currency,
        dailyBudgetMinor: doc.dailyBudgetMinor,
        ...(doc.maxCpaMinor !== undefined ? { maxCpaMinor: doc.maxCpaMinor } : {}),
        status: doc.status,
      }));
    },
    async upsertDailyMetrics(metric) {
      if (!isValidObjectIdValue(metric.workspaceId) || !isValidObjectIdValue(metric.adCampaignId)) return;
      const camp = await AdCampaignModel.findOne({ workspaceId: metric.workspaceId, _id: metric.adCampaignId })
        .select('organizationId')
        .lean();
      if (!camp) return;
      await AdMetricsDailyModel.findOneAndUpdate(
        {
          workspaceId: metric.workspaceId,
          platform: metric.platform,
          externalCampaignId: metric.externalCampaignId,
          dateKey: metric.dateKey,
        },
        {
          $set: {
            adCampaignId: new Types.ObjectId(metric.adCampaignId),
            currency: metric.currency,
            spendMinor: metric.spendMinor,
            impressions: metric.impressions,
            clicks: metric.clicks,
            conversions: metric.conversions,
            revenueMinor: metric.revenueMinor,
            cpcMinor: metric.cpcMinor,
            cpmMinor: metric.cpmMinor,
            ctrPercent: metric.ctrPercent,
            cplMinor: metric.cplMinor,
            roas: metric.roas,
          },
          $setOnInsert: {
            workspaceId: new Types.ObjectId(metric.workspaceId),
            organizationId: camp.organizationId,
          },
        },
        { upsert: true, new: true }
      );
    },
    async evaluateAutoPause(workspaceId, campaignId, metrics) {
      const result = await adsService.evaluateAutoPauseRules(workspaceId, campaignId, metrics);
      return { paused: result.status === 'AUTO_PAUSED_CPA' };
    },
    async enqueuePauseFallback(campaign) {
      await enqueueOutboxEvent({
        workspaceId: campaign.workspaceId,
        eventType: 'ads.campaign.status_update',
        aggregateType: 'AdCampaign',
        aggregateId: campaign.id,
        idempotencyKey: `ads.campaign.status_update:${campaign.id}:PAUSED:fallback`,
        payload: {
          campaignId: campaign.id,
          workspaceId: campaign.workspaceId,
          platform: campaign.platform,
          ...(campaign.integrationId ? { integrationId: campaign.integrationId } : {}),
          ...(campaign.externalCampaignId ? { externalCampaignId: campaign.externalCampaignId } : {}),
          targetStatus: 'PAUSED',
          trigger: 'auto_pause_cpa_fallback',
        },
      });
    },
  };

  const conversionsRepo: WorkerConversionsRepo = {
    async loadConversion(workspaceId, conversionId) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(conversionId)) return null;
      const doc = await ConversionEventModel.findOne({ workspaceId, _id: conversionId }).lean();
      if (!doc) return null;
      return {
        id: doc._id.toHexString(),
        workspaceId: doc.workspaceId.toHexString(),
        idempotencyKey: doc.idempotencyKey,
        eventName: doc.eventName,
        eventTimeUnix: doc.eventTimeUnix,
        ...(doc.valueMinor !== undefined ? { valueMinor: doc.valueMinor } : {}),
        ...(doc.currency ? { currency: doc.currency } : {}),
        ...(doc.fbp ? { fbp: doc.fbp } : {}),
        ...(doc.fbc ? { fbc: doc.fbc } : {}),
        ...(doc.gclid ? { gclid: doc.gclid } : {}),
        ...(doc.eventSourceUrl ? { eventSourceUrl: doc.eventSourceUrl } : {}),
        hashedUserData: (doc.hashedUserData ?? {}) as HashedUserDataDoc,
        destinations: doc.destinations,
      };
    },
    async resolveTargetCredentials(workspaceId, provider, target) {
      const secrets = await resolveAdCredentials(workspaceId, provider, target?.integrationId);
      if (!secrets) return null;
      const list = await integrationsService.listIntegrations(workspaceId, { provider }).catch(() => []);
      const pub = target?.integrationId
        ? list.find((item) => item.id === target.integrationId)
        : list.find((item) => item.status === 'active');
      if (provider === 'meta_ads') {
        const pixelId = secrets.pixelId ?? secrets.metaPixelId ?? target?.pixelId ?? pub?.metadata?.pixelId ?? pub?.metadata?.metaPixelId;
        return { ...secrets, ...(secrets.capiAccessToken ? { accessToken: secrets.capiAccessToken } : {}), ...(pixelId ? { pixelId } : {}) };
      }
      const customerId = secrets.customerId ?? target?.customerId ?? pub?.metadata?.customerId ?? pub?.accountExternalId;
      const conversionActionId = secrets.conversionActionId ?? secrets.conversionAction ?? target?.conversionActionId ?? pub?.metadata?.conversionActionId ?? pub?.metadata?.conversionAction;
      const clientId = secrets.clientId ?? rawEnv?.GOOGLE_ADS_CLIENT_ID;
      const clientSecret = secrets.clientSecret ?? rawEnv?.GOOGLE_ADS_CLIENT_SECRET;
      return { ...secrets, ...(customerId ? { customerId } : {}), ...(conversionActionId ? { conversionActionId } : {}), ...(clientId ? { clientId } : {}), ...(clientSecret ? { clientSecret } : {}) };
    },
    async saveDeliveryOutcome(workspaceId, conversionId, update) {
      if (!isValidObjectIdValue(workspaceId) || !isValidObjectIdValue(conversionId)) return;
      await ConversionEventModel.updateOne(
        { workspaceId, _id: conversionId },
        {
          $set: {
            dispatchStatus: update.status === 'sent' ? 'dispatched' : 'failed',
          },
        }
      );
    },
  };

  return { adsRepo, conversionsRepo };
}
