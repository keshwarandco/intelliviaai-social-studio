import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { AdPlatform, SupportedCurrency } from '@intellivia/shared';
import type { AdPlatformAdapter, ComputedAdMetrics } from '../providers/ads-adapter.types.js';
import { GoogleAdsAdapter } from '../providers/google-ads.adapter.js';
import { LinkedInAdsAdapter } from '../providers/linkedin-ads.adapter.js';
import { MetaAdsAdapter } from '../providers/meta-ads.adapter.js';

export const ADS_SYNC_QUEUE = 'ads-sync';

export interface AdsSyncJobData {
  workspaceId?: string;
  dateKey?: string;
}

export interface ActiveSyncCampaign {
  id: string;
  workspaceId: string;
  platform: AdPlatform;
  integrationId?: string;
  externalCampaignId?: string;
  currency: SupportedCurrency;
  dailyBudgetMinor: number;
  maxCpaMinor?: number;
  status: string;
}

export interface DailyMetricUpsert extends ComputedAdMetrics {
  workspaceId: string;
  adCampaignId: string;
  platform: AdPlatform;
  externalCampaignId: string;
  currency: SupportedCurrency;
  dateKey: string;
}

export interface AdsSyncDeps {
  listActiveCampaigns: (workspaceId?: string) => Promise<ActiveSyncCampaign[]>;
  resolveAdCredentials: (
    workspaceId: string,
    platform: AdPlatform,
    integrationId?: string
  ) => Promise<Record<string, string> | null>;
  upsertDailyMetrics: (metric: DailyMetricUpsert) => Promise<void>;
  evaluateAutoPause: (
    workspaceId: string,
    campaignId: string,
    metrics: ComputedAdMetrics
  ) => Promise<{ paused: boolean }>;
  enqueuePauseFallback?: (campaign: ActiveSyncCampaign) => Promise<void>;
  meta?: AdPlatformAdapter;
  google?: AdPlatformAdapter;
  linkedin?: AdPlatformAdapter;
}

function selectAdapter(
  platform: AdPlatform,
  deps: Pick<AdsSyncDeps, 'meta' | 'google' | 'linkedin'>
): AdPlatformAdapter | null {
  if (platform === 'meta_ads') return deps.meta ?? new MetaAdsAdapter();
  if (platform === 'google_ads') return deps.google ?? new GoogleAdsAdapter();
  if (platform === 'linkedin_ads') return deps.linkedin ?? new LinkedInAdsAdapter();
  return null;
}

/**
 * Syncs hourly/daily ad spend & conversion metrics for active campaigns, computes CPL/ROAS,
 * and triggers remote + local auto-pause whenever CPA thresholds are breached.
 */
export async function executeAdsSyncJob(
  data: AdsSyncJobData,
  deps: AdsSyncDeps
): Promise<{ synced: number; autoPaused: number; errors: number }> {
  const dateKey = data.dateKey ?? new Date().toISOString().slice(0, 10);
  const campaigns = await deps.listActiveCampaigns(data.workspaceId);

  let synced = 0;
  let autoPaused = 0;
  let errors = 0;

  for (const campaign of campaigns) {
    if (!campaign.externalCampaignId) continue;
    const adapter = selectAdapter(campaign.platform, deps);
    if (!adapter) continue;

    try {
      const creds = await deps.resolveAdCredentials(
        campaign.workspaceId,
        campaign.platform,
        campaign.integrationId
      );
      if (!creds) continue;

      const metrics = await adapter.fetchDailyMetrics({
        externalCampaignId: campaign.externalCampaignId,
        dateKey,
        credentials: creds,
      });

      await deps.upsertDailyMetrics({
        workspaceId: campaign.workspaceId,
        adCampaignId: campaign.id,
        platform: campaign.platform,
        externalCampaignId: campaign.externalCampaignId,
        currency: campaign.currency,
        dateKey,
        ...metrics,
      });
      synced += 1;

      const pauseRes = await deps.evaluateAutoPause(campaign.workspaceId, campaign.id, metrics);
      if (pauseRes.paused) {
        try {
          await adapter.updateStatus({
            externalCampaignId: campaign.externalCampaignId,
            status: 'PAUSED',
            credentials: creds,
          });
          autoPaused += 1;
        } catch {
          if (deps.enqueuePauseFallback) {
            try {
              await deps.enqueuePauseFallback(campaign);
              autoPaused += 1;
            } catch {
              errors += 1;
            }
          } else {
            errors += 1;
          }
        }
      }
    } catch {
      errors += 1;
    }
  }

  return { synced, autoPaused, errors };
}

export function createAdsSyncWorker(options: {
  connection: ConnectionOptions;
  concurrency: number;
  prefix: string;
  deps: AdsSyncDeps;
}): Worker {
  return new Worker<AdsSyncJobData>(
    ADS_SYNC_QUEUE,
    async (job: Job<AdsSyncJobData>) => executeAdsSyncJob(job.data ?? {}, options.deps),
    {
      connection: options.connection,
      concurrency: options.concurrency,
      prefix: options.prefix,
    }
  );
}
