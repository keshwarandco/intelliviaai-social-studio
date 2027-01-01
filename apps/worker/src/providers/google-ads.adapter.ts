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

function normalizeCustomerId(raw: string): string {
  return raw.replace(/[^0-9]/g, '');
}

/**
 * Google Ads API v18 REST adapter for Search/PMax campaign launch, pause/resume, and metrics sync.
 */
export class GoogleAdsAdapter implements AdPlatformAdapter {
  public readonly platform = 'google_ads' as const;
  private readonly fetchImpl?: FetchLike;
  private readonly baseUrl: string;

  constructor(options: { fetchImpl?: FetchLike; baseUrl?: string } = {}) {
    this.fetchImpl = options.fetchImpl;
    this.baseUrl = (options.baseUrl ?? 'https://googleads.googleapis.com/v18').replace(/\/+$/, '');
  }

  private buildHeaders(creds: Record<string, string>): Record<string, string> {
    const accessToken = creds.accessToken?.trim();
    const developerToken = creds.developerToken?.trim();
    if (!accessToken || !developerToken) {
      throw new Error('Google Ads requires accessToken and developerToken');
    }
    return {
      Authorization: `Bearer ${accessToken}`,
      'developer-token': developerToken,
    };
  }

  async launchCampaign(input: AdLaunchRequest): Promise<AdLaunchResult> {
    const customerId = normalizeCustomerId(input.credentials.customerId ?? '');
    if (!customerId) throw new Error('Google Ads requires customerId');
    const headers = this.buildHeaders(input.credentials);

    const res = await executeProviderRequest<{
      results?: Array<{ resourceName?: string }>;
    }>({
      provider: 'google_ads',
      url: `${this.baseUrl}/customers/${customerId}/campaigns:mutate`,
      headers,
      body: {
        operations: [
          {
            create: {
              name: input.name,
              advertisingChannelType: input.objective === 'AWARENESS' ? 'VIDEO' : 'SEARCH',
              status: 'ENABLED',
              dailyBudgetMicros: input.dailyBudgetMinor * 10_000,
              currencyCode: input.currency,
            },
          },
        ],
      },
      fetchImpl: this.fetchImpl,
    });

    const resourceName = res.data.results?.[0]?.resourceName;
    return {
      externalCampaignId: requireNonEmptyExternalId('google_ads', resourceName),
      status: 'ACTIVE',
    };
  }

  async updateStatus(input: AdStatusUpdateRequest): Promise<{ status: 'ACTIVE' | 'PAUSED' }> {
    const customerId = normalizeCustomerId(input.credentials.customerId ?? '');
    if (!customerId || !input.externalCampaignId.trim()) {
      throw new Error('Google Ads status update requires customerId and externalCampaignId');
    }
    await executeProviderRequest({
      provider: 'google_ads',
      url: `${this.baseUrl}/customers/${customerId}/campaigns:mutate`,
      headers: this.buildHeaders(input.credentials),
      body: {
        operations: [
          {
            update: {
              resourceName: input.externalCampaignId.trim(),
              status: input.status === 'ACTIVE' ? 'ENABLED' : 'PAUSED',
            },
            updateMask: 'status',
          },
        ],
      },
      fetchImpl: this.fetchImpl,
    });
    return { status: input.status };
  }

  async fetchDailyMetrics(input: AdMetricsFetchRequest): Promise<ComputedAdMetrics> {
    const customerId = normalizeCustomerId(input.credentials.customerId ?? '');
    if (!customerId || !input.externalCampaignId.trim()) {
      throw new Error('Google Ads metrics requires customerId and externalCampaignId');
    }
    const res = await executeProviderRequest<{
      results?: Array<{
        metrics?: {
          costMicros?: string | number;
          impressions?: string | number;
          clicks?: string | number;
          conversions?: string | number;
          conversionsValue?: string | number;
        };
      }>;
    }>({
      provider: 'google_ads',
      url: `${this.baseUrl}/customers/${customerId}/googleAds:search`,
      headers: this.buildHeaders(input.credentials),
      body: {
        query: `SELECT metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE campaign.resource_name = '${input.externalCampaignId.replace(/'/g, '')}' AND segments.date = '${input.dateKey.replace(/'/g, '')}'`,
      },
      fetchImpl: this.fetchImpl,
    });

    const m = res.data.results?.[0]?.metrics;
    return computeDerivedAdMetrics({
      spendMinor: Math.round(Number(m?.costMicros ?? 0) / 10_000),
      impressions: Number(m?.impressions ?? 0),
      clicks: Number(m?.clicks ?? 0),
      conversions: Number(m?.conversions ?? 0),
      revenueMinor: Math.round(Number(m?.conversionsValue ?? 0) * 100),
    });
  }
}
