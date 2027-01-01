import {
  computeDerivedAdMetrics,
  type AdLaunchRequest,
  type AdLaunchResult,
  type AdMetricsFetchRequest,
  type AdPlatformAdapter,
  type AdStatusUpdateRequest,
  type ComputedAdMetrics,
} from './ads-adapter.types.js';
import { executeProviderRequest, requireNonEmptyExternalId, type FetchLike } from './http-client.js';

const OBJECTIVE_MAP: Record<string, string> = {
  AWARENESS: 'OUTCOME_AWARENESS',
  TRAFFIC: 'OUTCOME_TRAFFIC',
  ENGAGEMENT: 'OUTCOME_ENGAGEMENT',
  LEAD_GENERATION: 'OUTCOME_LEADS',
  SALES_CONVERSIONS: 'OUTCOME_SALES',
};

export interface MetaAdsAdapterOptions {
  fetchImpl?: FetchLike;
  baseUrl?: string;
  pauseOverride?: (input: AdStatusUpdateRequest) => Promise<{ status: 'ACTIVE' | 'PAUSED' }>;
}

/**
 * Meta Marketing API v21.0 adapter for campaign launch, status updates, and hourly insights.
 */
export class MetaAdsAdapter implements AdPlatformAdapter {
  public readonly platform = 'meta_ads' as const;
  private readonly fetchImpl?: FetchLike;
  private readonly baseUrl: string;
  private readonly pauseOverride?: (input: AdStatusUpdateRequest) => Promise<{ status: 'ACTIVE' | 'PAUSED' }>;

  constructor(options: MetaAdsAdapterOptions = {}) {
    this.fetchImpl = options.fetchImpl;
    this.baseUrl = (options.baseUrl ?? 'https://graph.facebook.com/v21.0').replace(/\/+$/, '');
    this.pauseOverride = options.pauseOverride;
  }

  async launchCampaign(input: AdLaunchRequest): Promise<AdLaunchResult> {
    const accessToken = input.credentials.accessToken?.trim();
    const rawAccountId = input.credentials.adAccountId?.trim();
    if (!accessToken || !rawAccountId) {
      throw new Error('Meta Ads requires accessToken and adAccountId');
    }
    const accountId = rawAccountId.startsWith('act_') ? rawAccountId : `act_${rawAccountId}`;

    const res = await executeProviderRequest<{ id?: string }>({
      provider: 'meta_ads',
      url: `${this.baseUrl}/${encodeURIComponent(accountId)}/campaigns`,
      headers: { Authorization: `Bearer ${accessToken}` },
      body: {
        name: input.name,
        objective: OBJECTIVE_MAP[input.objective] ?? 'OUTCOME_LEADS',
        status: 'ACTIVE',
        daily_budget: input.dailyBudgetMinor,
        special_ad_categories: [],
      },
      fetchImpl: this.fetchImpl,
    });

    return {
      externalCampaignId: requireNonEmptyExternalId('meta_ads', res.data.id),
      status: 'ACTIVE',
    };
  }

  async updateStatus(input: AdStatusUpdateRequest): Promise<{ status: 'ACTIVE' | 'PAUSED' }> {
    if (this.pauseOverride && input.status === 'PAUSED') {
      return this.pauseOverride(input);
    }
    const accessToken = input.credentials.accessToken?.trim();
    if (!accessToken || !input.externalCampaignId.trim()) {
      throw new Error('Meta Ads status update requires accessToken and externalCampaignId');
    }
    await executeProviderRequest({
      provider: 'meta_ads',
      url: `${this.baseUrl}/${encodeURIComponent(input.externalCampaignId.trim())}`,
      headers: { Authorization: `Bearer ${accessToken}` },
      body: { status: input.status },
      fetchImpl: this.fetchImpl,
    });
    return { status: input.status };
  }

  async fetchDailyMetrics(input: AdMetricsFetchRequest): Promise<ComputedAdMetrics> {
    const accessToken = input.credentials.accessToken?.trim();
    if (!accessToken || !input.externalCampaignId.trim()) {
      throw new Error('Meta Ads insights requires accessToken and externalCampaignId');
    }
    const res = await executeProviderRequest<{
      data?: Array<{
        spend?: string;
        impressions?: string;
        clicks?: string;
        actions?: Array<{ action_type?: string; value?: string }>;
        action_values?: Array<{ action_type?: string; value?: string }>;
      }>;
    }>({
      provider: 'meta_ads',
      method: 'GET',
      url: `${this.baseUrl}/${encodeURIComponent(input.externalCampaignId.trim())}/insights?fields=spend,impressions,clicks,actions,action_values&time_range=${encodeURIComponent(JSON.stringify({ since: input.dateKey, until: input.dateKey }))}`,
      headers: { Authorization: `Bearer ${accessToken}` },
      fetchImpl: this.fetchImpl,
    });

    const row = res.data.data?.[0];
    const spendMinor = Math.round(Number(row?.spend ?? 0) * 100);
    const impressions = Number(row?.impressions ?? 0);
    const clicks = Number(row?.clicks ?? 0);
    const conversions = (row?.actions ?? [])
      .filter((a) => a.action_type === 'lead' || a.action_type === 'purchase')
      .reduce((sum, a) => sum + Number(a.value ?? 0), 0);
    const revenueMinor = Math.round(
      (row?.action_values ?? [])
        .filter((a) => a.action_type === 'purchase')
        .reduce((sum, a) => sum + Number(a.value ?? 0), 0) * 100
    );

    return computeDerivedAdMetrics({ spendMinor, impressions, clicks, conversions, revenueMinor });
  }
}
