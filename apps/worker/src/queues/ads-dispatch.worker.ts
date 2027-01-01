import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { AdPlatform, CampaignObjective, SupportedCurrency, TargetCountry } from '@intellivia/shared';
import type { AdPlatformAdapter } from '../providers/ads-adapter.types.js';
import { GoogleAdsAdapter } from '../providers/google-ads.adapter.js';
import { LinkedInAdsAdapter } from '../providers/linkedin-ads.adapter.js';
import { MetaAdsAdapter } from '../providers/meta-ads.adapter.js';

export const ADS_DISPATCH_QUEUE = 'ads-dispatch';

export interface AdsDispatchJobData {
  eventType?: 'ads.campaign.launch' | 'ads.campaign.status_update';
  workspaceId: string;
  campaignId: string;
  platform: AdPlatform;
  integrationId?: string;
  targetStatus?: 'ACTIVE' | 'PAUSED';
}

export interface AdsDispatchCampaignRecord {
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
}

export interface AdsDispatchOutcome {
  status: 'ACTIVE' | 'PAUSED' | 'FAILED';
  externalCampaignId?: string;
  externalAdSetId?: string;
  externalAdId?: string;
  lastSyncError?: string;
}

export interface AdsDispatchDeps {
  loadCampaign: (workspaceId: string, campaignId: string) => Promise<AdsDispatchCampaignRecord | null>;
  resolveAdCredentials: (
    workspaceId: string,
    platform: AdPlatform,
    integrationId?: string
  ) => Promise<Record<string, string> | null>;
  saveOutcome: (workspaceId: string, campaignId: string, outcome: AdsDispatchOutcome) => Promise<void>;
  meta?: AdPlatformAdapter;
  google?: AdPlatformAdapter;
  linkedin?: AdPlatformAdapter;
}

function selectAdapter(
  platform: AdPlatform,
  deps: Pick<AdsDispatchDeps, 'meta' | 'google' | 'linkedin'>
): AdPlatformAdapter | null {
  if (platform === 'meta_ads') return deps.meta ?? new MetaAdsAdapter();
  if (platform === 'google_ads') return deps.google ?? new GoogleAdsAdapter();
  if (platform === 'linkedin_ads') return deps.linkedin ?? new LinkedInAdsAdapter();
  return null;
}

/**
 * Executes an `ads.campaign.launch` or `ads.campaign.status_update` worker job,
 * failing closed with `FAILED` + `lastSyncError` when credentials or provider calls fail.
 */
export async function executeAdsDispatchJob(
  data: AdsDispatchJobData,
  deps: AdsDispatchDeps
): Promise<AdsDispatchOutcome> {
  const campaign = await deps.loadCampaign(data.workspaceId, data.campaignId);
  if (!campaign) {
    return { status: 'FAILED', lastSyncError: 'Campaign not found' };
  }

  const adapter = selectAdapter(campaign.platform, deps);
  if (!adapter) {
    const out: AdsDispatchOutcome = {
      status: 'FAILED',
      lastSyncError: `Unsupported ad platform: ${campaign.platform}`,
    };
    await deps.saveOutcome(campaign.workspaceId, campaign.id, out);
    return out;
  }

  try {
    const creds = await deps.resolveAdCredentials(
      campaign.workspaceId,
      campaign.platform,
      data.integrationId ?? campaign.integrationId
    );
    if (!creds) {
      throw new Error(`Missing active credentials for ${campaign.platform}`);
    }

    if (data.eventType === 'ads.campaign.status_update') {
      if (!campaign.externalCampaignId) {
        throw new Error('Cannot update ad campaign status without externalCampaignId');
      }
      const targetStatus = data.targetStatus ?? 'PAUSED';
      const updated = await adapter.updateStatus({
        externalCampaignId: campaign.externalCampaignId,
        status: targetStatus,
        credentials: creds,
      });
      const out: AdsDispatchOutcome = { status: updated.status };
      await deps.saveOutcome(campaign.workspaceId, campaign.id, out);
      return out;
    }

    const launched = await adapter.launchCampaign({
      name: campaign.name,
      objective: campaign.objective,
      currency: campaign.currency,
      dailyBudgetMinor: campaign.dailyBudgetMinor,
      targetCountries: campaign.targetCountries,
      credentials: creds,
    });

    const out: AdsDispatchOutcome = {
      status: launched.status,
      externalCampaignId: launched.externalCampaignId,
      externalAdSetId: launched.externalAdSetId,
      externalAdId: launched.externalAdId,
    };
    await deps.saveOutcome(campaign.workspaceId, campaign.id, out);
    return out;
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 1500);
    const out: AdsDispatchOutcome = { status: 'FAILED', lastSyncError: message };
    await deps.saveOutcome(campaign.workspaceId, campaign.id, out);
    return out;
  }
}

export function createAdsDispatchWorker(options: {
  connection: ConnectionOptions;
  concurrency: number;
  prefix: string;
  deps: AdsDispatchDeps;
}): Worker {
  return new Worker<AdsDispatchJobData>(
    ADS_DISPATCH_QUEUE,
    async (job: Job<AdsDispatchJobData>) => executeAdsDispatchJob(job.data, options.deps),
    {
      connection: options.connection,
      concurrency: options.concurrency,
      prefix: options.prefix,
    }
  );
}
